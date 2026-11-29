// A plugin for server tests. `integration-broken` fails `describe`; any
// other id answers `describe` and `init`. It exits on `shutdown` or when
// stdin closes.

const id = process.env.PLEXUS_PLUGIN_ID;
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
      if (id === "integration-broken") {
        send({
          id: msg.id,
          result: { ok: false, code: "internal", reason: "broken" },
        });
        return;
      }
      send({
        id: msg.id,
        result: {
          ok: true,
          id,
          interface: "integration",
          protocol: 1,
          version: "0.1.0",
          capabilities: {
            refs: true,
            poll: true,
            actions: false,
            ref_kinds: ["item"],
          },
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
