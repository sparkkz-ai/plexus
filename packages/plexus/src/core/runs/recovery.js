// Start-up recovery step R7 for runs (behaviour `server.md`): every
// `running` run whose worker session is ended or absent becomes `abandoned`.

import { listPlaces } from "../records/jobs.js";
import {
  jobRuns,
  now,
  RUN_RECORD_KIND,
  recordText,
  runPlace,
} from "../records/runs.js";
import { abandoned, statusEvent } from "./commands.js";

/**
 * @typedef {import("../records/runs.js").RunRecord} RunRecord
 */

/**
 * The `recovery.abandonedRuns` hook of the server. Idempotent: a pass that
 * finds nothing to change writes nothing. The server frees the leases.
 * @param {import("../server/index.js").HookContext} ctx
 */
export async function abandonedRuns(ctx) {
  const session = ctx.state.db.prepare(
    "SELECT state FROM sessions WHERE id = ?",
  );
  /** @type {{ dir: string, record: RunRecord }[]} */
  const stale = [];
  for (const place of await listPlaces(ctx.dataDir)) {
    for (const record of await jobRuns(ctx.store, place.dir)) {
      if (record.status !== "running") continue;
      const row = /** @type {{ state: string } | undefined} */ (
        record.session ? session.get(record.session) : undefined
      );
      if (!row || row.state === "ended") stale.push({ dir: place.dir, record });
    }
  }
  if (stale.length === 0) return;
  const ended = now(ctx.clock, ctx.settings?.timezone ?? "system");
  /** @type {RunRecord[]} */
  const moved = stale.map((s) => abandoned(s.record, ended));
  await ctx.writePath.run({
    command: "startup",
    detail: "runs",
    actor: "server",
    async documents(docs) {
      for (const [i, s] of stale.entries()) {
        await docs.write(
          runPlace(s.dir, s.record.run).record,
          recordText(moved[i]),
          RUN_RECORD_KIND,
        );
      }
    },
    rows: () => ({
      events: moved.map((r) => statusEvent(r, "running", "server")),
    }),
  });
}
