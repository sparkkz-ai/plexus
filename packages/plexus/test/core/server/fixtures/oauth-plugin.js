// An integration plugin that records the config and secrets it gets in `init`
// to `inits.jsonl` in its plugin folder (SL-1 sign-in tests).

import fs from "node:fs";
import path from "node:path";

const id = String(process.env.PLEXUS_PLUGIN_ID);
const dir = String(process.env.PLEXUS_PLUGIN_DIR);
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
  switch (msg.method) {
    case "describe":
      send({
        id: msg.id,
        result: {
          ok: true,
          id,
          interface: "integration",
          protocol: 1,
          version: "0.1.0",
          capabilities: { refs: false, poll: false, actions: false },
        },
      });
      return;
    case "init":
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        path.join(dir, "inits.jsonl"),
        `${JSON.stringify({ config: msg.params.config, secrets: msg.params.secrets })}\n`,
      );
      send({ id: msg.id, result: { ok: true } });
      return;
    case "shutdown":
      send({ id: msg.id, result: { ok: true } });
      setTimeout(() => process.exit(0), 10);
      return;
    default:
      send({ id: msg.id, result: { ok: true } });
  }
}
