// A host or runtime plugin for the server assembly tests: `host-*` and
// `runtime-*` ids describe themselves with that interface. The runtime
// answers `model` and `permissions`; the host spawns by a tool call. It
// exits on `shutdown` or when stdin closes. The host writes the params of
// its last `spawn` to `spawn.json` in its plugin folder.

import fs from "node:fs";
import path from "node:path";

const id = String(process.env.PLEXUS_PLUGIN_ID);
const kind = id.startsWith("host-") ? "host" : "runtime";
/** @param {any} msg */
const send = (msg) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (/** @type {string} */ chunk) => {
  buffer += chunk;
  let at = buffer.indexOf("\n");
  while (at >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    at = buffer.indexOf("\n");
    handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));

/** @param {any} msg */
function handle(msg) {
  /** @param {Record<string, unknown>} result */
  const reply = (result) =>
    send({ id: msg.id, result: { ok: true, ...result } });
  switch (msg.method) {
    case "describe":
      reply({
        id,
        interface: kind,
        protocol: 1,
        version: "0.1.0",
        capabilities:
          kind === "host"
            ? { spawn: "tool_call", runtime_launch: "folder" }
            : {},
      });
      return;
    case "model":
      reply({ id: `model-${msg.params.tier}` });
      return;
    case "permissions":
      reply({
        launch: {
          argv: ["--settings", "{file:settings.json}"],
          files: [{ name: "settings.json", content: '{"role":"x"}\n' }],
        },
        folder: [],
      });
      return;
    case "spawn":
      fs.mkdirSync(String(process.env.PLEXUS_PLUGIN_DIR), { recursive: true });
      fs.writeFileSync(
        path.join(String(process.env.PLEXUS_PLUGIN_DIR), "spawn.json"),
        JSON.stringify(msg.params),
      );
      reply({ tool_call: { name: "spawn", arguments: {} } });
      return;
    case "shutdown":
      reply({});
      setTimeout(() => process.exit(0), 10);
      return;
    default:
      reply({});
  }
}
