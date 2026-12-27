// Shutdown (server.md, "Shutdown"): each step is logged with its duration,
// and each wait ends at its limit or when a second signal forces the stop.

import type http from "node:http";
import { lockPath, removeFile, serverJsonPath } from "../lock/index.js";
import type { Folders, InFlight } from "./folders.ts";
import type { Setup } from "./options.ts";
import type { Services } from "./services.ts";
import { errorText } from "./startup-error.ts";

export function createShutdown(
  setup: Setup,
  { state, writePath }: Folders,
  { scheduler, supervisor, oauth }: Services,
  {
    server,
    events,
    inFlight,
  }: { server: http.Server; events: { close(): void }; inFlight: InFlight },
) {
  const { dataDir, clock, timers, limits, log } = setup;
  let force = () => {};
  const forced = new Promise<void>((resolve) => {
    force = resolve;
  });

  /** Runs `fn`, waiting at most `ms`. Never throws. */
  async function wait(what: string, fn: () => unknown, ms?: number) {
    let timer: unknown = null;
    const begun = clock.nowMs();
    const work = Promise.resolve()
      .then(fn)
      .catch((err) => log(`shutdown: ${what} failed: ${errorText(err)}`, err));
    await Promise.race([
      work,
      forced,
      ...(ms === undefined
        ? []
        : [
            new Promise<void>((resolve) => {
              timer = timers.setTimeout(resolve, ms);
            }),
          ]),
    ]);
    if (timer !== null) timers.clearTimeout(timer);
    log(`shutdown: ${what} took ${clock.nowMs() - begun} ms`);
  }

  return {
    /** Ends every wait: the rest of the shutdown runs at once. */
    force: () => force(),

    async run() {
      // Refuse new connections, and end the event streams, which would
      // otherwise count as in flight.
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeIdleConnections();
      events.close();
      await wait("stopping the scheduler", () => scheduler.stop?.());
      // Commands under way, including any send.
      await wait("waiting for commands", inFlight.drained, limits.commandsMs);
      await wait(
        "waiting for scheduler entries",
        () => scheduler.drain?.(),
        limits.schedulerMs,
      );
      await wait("interrupting scheduler entries", () =>
        scheduler.interrupt?.(),
      );
      await wait("the last commit", writePath.close);
      oauth.close();
      await wait(
        "stopping plugins",
        () => supervisor.shutdown(),
        limits.pluginsMs,
      );
      server.closeAllConnections();
      await closed;
      await state
        .close()
        .catch((err: unknown) =>
          log(`closing the state database failed: ${errorText(err)}`, err),
        );
      // The lock last: until then no other server may start.
      for (const file of [serverJsonPath(dataDir), lockPath(dataDir)]) {
        await removeFile(file).catch((err: unknown) =>
          log(`deleting ${file} failed: ${errorText(err)}`, err),
        );
      }
    },
  };
}
