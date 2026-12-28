// The `listening` step: the HTTP listener on 127.0.0.1 and `server.json`.

import http from "node:http";
import type { AddressInfo } from "node:net";
import { createHttpHandler } from "../../front/http/index.js";
import { createEventStream, trackCommits } from "../../front/http/sse/index.js";
import { writeServerJson } from "../lock/index.js";
import { readExtFile } from "../packages/index.js";
import { createInvoke, type loadRegistry } from "../registry/index.js";
import { createRevive } from "../sessions/revive.ts";
import { FORMAT_VERSION } from "../store/state/index.js";
import { currentThemes, themeCss } from "../themes/index.ts";
import type { Folders, InFlight } from "./folders.ts";
import type { Handler } from "./handlers.js";
import type { Setup } from "./options.ts";
import type { Services } from "./services.ts";
import { StartupError } from "./startup-error.ts";

export async function listen(
  setup: Setup,
  { state, writePath, now }: Folders,
  { auth }: Services,
  o: {
    registry: ReturnType<typeof loadRegistry>;
    handlers: Record<string, Handler>;
    inFlight: InFlight;
    started: string;
    stopping(): boolean;
    undo(fn: () => unknown): void;
  },
) {
  const { dataDir, configDir, log, pid, version } = setup;
  const { registry } = o;
  const credentials = setup.credentials ?? auth.credentials;
  const api = registry.registry.api;
  const events = createEventStream({
    state,
    api,
    timers: setup.timers,
    credentials,
  });
  o.undo(() => events.close());
  trackCommits(state, events.committed);
  const handle = createHttpHandler({
    invoke: createInvoke({
      registry,
      credentials,
      handlers: o.handlers,
      state,
      writePath,
      revive: createRevive({ state, writePath, log }),
      ids: setup.nextId,
      log,
    }),
    registry,
    credentials,
    ids: setup.nextId,
    rev: () => state.storeRev(),
    health: { version, api, pid, started: o.started },
    stopping: o.stopping,
    log,
    events,
    pairing: auth.pairing,
    dataDir,
    themes: async () => themeCss(await currentThemes(configDir, setup.env)),
    ext: (pkg, file) => readExtFile({ dataDir, configDir }, pkg, file),
  });
  const server = http.createServer((req, res) => {
    res.once("close", o.inFlight.enter());
    handle(req, res);
  });

  const wanted = setup.port ?? now.settings.server?.port ?? 7420;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: wanted }, () => {
      server.off("error", reject);
      resolve();
    });
  }).catch((err) => {
    if (err?.code !== "EADDRINUSE") throw err;
    throw new StartupError(
      "listening",
      `Port ${wanted} is in use by another program. Set another as server.port in config/local.yaml in the config folder, or stop that program.`,
    );
  });
  o.undo(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const { port } = server.address() as AddressInfo;
  await writeServerJson(dataDir, {
    pid,
    port,
    version,
    api,
    format_version: FORMAT_VERSION,
    started: o.started,
  });
  return { server, events, port };
}
