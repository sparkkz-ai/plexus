// An integration plugin that records each poll's cursor and config to
// `polls.jsonl` in its plugin folder and returns one item and a counting
// cursor (SL-2 backfill tests). It also answers `refs.get`.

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
          capabilities: {
            refs: false,
            poll: !id?.includes("nopoll"),
            actions: false,
          },
        },
      });
      return;
    case "poll": {
      fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(
        path.join(dir, "polls.jsonl"),
        `${JSON.stringify({ cursor: msg.params.cursor, config: msg.params.config })}\n`,
      );
      const n = Number(msg.params.cursor ?? 0) + 1;
      send({
        id: msg.id,
        result: {
          ok: true,
          items: [{ key: `K:${n}`, kind: "message", title: `Item ${n}` }],
          cursor: String(n),
        },
      });
      return;
    }
    case "refs.get":
      // The number says what became of it: 1 merged, 2 closed, others open.
      send({
        id: msg.id,
        result: {
          ok: true,
          items: msg.params.refs.map((/** @type {any} */ ref) => {
            const n = ref.id.split("#")[1];
            return {
              ref,
              ok: true,
              title: `Pull request ${n}`,
              state: n === "1" || n === "2" ? "closed" : "open",
              url: `https://example.com/pull/${n}`,
              ...(n === "1" ? { detail: { merged: true } } : {}),
            };
          }),
        },
      });
      return;
    case "shutdown":
      send({ id: msg.id, result: { ok: true } });
      setTimeout(() => process.exit(0), 10);
      return;
    default:
      send({ id: msg.id, result: { ok: true } });
  }
}
