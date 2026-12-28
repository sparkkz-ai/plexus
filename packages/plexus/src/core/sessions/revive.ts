// A lost session that calls Plexus with its own token is plainly running, so
// it is live again at once, without waiting for the next reconciliation.

import type { StateDb } from "../store/state/index.js";
import type { WriteCommand } from "../write/index.js";
import { stateEvent } from "./commands.js";

export interface ReviveDeps {
  state: Pick<StateDb, "db">;
  writePath: { run: (cmd: WriteCommand) => Promise<unknown> };
  log: (message: string, error: unknown) => void;
}

/** Marks a session live if it is `lost`; leaves any other state alone. */
export function createRevive({ state, writePath, log }: ReviveDeps) {
  return async function revive(id: string): Promise<void> {
    const row = state.db
      .prepare("SELECT id, job, run, state FROM sessions WHERE id = ?")
      .get(id) as Record<string, any> | undefined;
    if (row?.state !== "lost") return;
    const actor = `session:${id}`;
    try {
      await writePath.run({
        command: "session.revive",
        actor,
        job: row.job ?? undefined,
        rows(tx) {
          const { changes } = tx.db
            .prepare(
              "UPDATE sessions SET state = 'live', last_seen_at = ?, rev = rev + 1 WHERE id = ? AND state = 'lost'",
            )
            .run(tx.nowMs, id);
          if (changes === 0) return {};
          return { events: [stateEvent(row, "lost", "live", actor)] };
        },
      });
    } catch (err) {
      // The call is then refused as before; the next reconcile may revive it.
      log(`session ${id} could not be marked live`, err);
    }
  };
}
