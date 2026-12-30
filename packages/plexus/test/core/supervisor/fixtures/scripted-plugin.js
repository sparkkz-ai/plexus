// A scripted plugin for supervisor tests that the fakes cannot cover: it
// ignores `shutdown`, stdin closing and SIGTERM; it answers `refs.get` with an
// id the server never sent; and it logs to stderr when it receives and answers
// `poll`, which it answers after a short delay. It logs its pid at start. Its
// config's `problems` come back from `init` and `poll`; `fail` fails the poll.

const id = process.env.PLEXUS_PLUGIN_ID;
/** @param {string} text */
const log = (text) => process.stderr.write(`${text}\n`);
/** @param {any} msg */
const send = (msg) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...msg })}\n`);

log(`pid ${process.pid}`);
process.on("SIGTERM", () => log("sigterm"));
setInterval(() => {}, 60000);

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
process.stdin.on("end", () => log("stdin closed"));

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
            refs: true,
            poll: true,
            actions: false,
            ref_kinds: ["item"],
          },
        },
      });
      return;
    case "init":
      send({
        id: msg.id,
        result: { ok: true, problems: msg.params.config?.problems },
      });
      return;
    case "ping":
      send({ id: msg.id, result: { ok: true } });
      return;
    case "shutdown":
      log("recv shutdown");
      return;
    case "refs.get":
      send({ id: msg.id + 1000, result: { ok: true, items: [] } });
      return;
    case "poll":
      log(`recv poll ${msg.id}`);
      setTimeout(() => {
        log(`reply poll ${msg.id}`);
        const { problems, fail } = msg.params.config ?? {};
        send({
          id: msg.id,
          result: fail
            ? { ok: false, code: fail, reason: "poll refused" }
            : { ok: true, items: [], cursor: "0", problems },
        });
      }, 200);
      return;
    default:
      send({
        id: msg.id,
        result: { ok: false, code: "unsupported", reason: "not scripted" },
      });
  }
}
