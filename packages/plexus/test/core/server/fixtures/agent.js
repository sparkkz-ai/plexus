// A host or runtime plugin for the SV-8 start-up tests: `host-*` and
// `runtime-*` ids describe themselves with that interface. The runtime
// answers `permissions` and `installSkills` and appends each call's method
// and params to `calls.jsonl` in its plugin folder; an id containing
// `broken` answers both with `{ok:false}`; one containing `policy` writes the
// policy it is given into its permission file as well. The host's `list` reports the
// session `ref-1` as live. It exits on `shutdown` or when stdin closes.

import fs from "node:fs";
import path from "node:path";

const id = String(process.env.PLEXUS_PLUGIN_ID);
const dir = String(process.env.PLEXUS_PLUGIN_DIR);
const kind = id.startsWith("host-") ? "host" : "runtime";
const broken = id.includes("broken");
const echoPolicy = id.includes("policy");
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

/** @param {string} method @param {unknown} params */
function record(method, params) {
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(
    path.join(dir, "calls.jsonl"),
    `${JSON.stringify({ method, params })}\n`,
  );
}

/** @param {any} msg */
function handle(msg) {
  /** @param {Record<string, unknown>} result */
  const reply = (result) =>
    send({ id: msg.id, result: { ok: true, ...result } });
  const fail = () =>
    send({
      id: msg.id,
      result: { ok: false, code: "unavailable", reason: "broken" },
    });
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
            : { interactive: true, agent: "fake" },
      });
      return;
    case "permissions":
      record(msg.method, msg.params);
      if (broken) return fail();
      reply({
        launch: {
          argv: ["--settings", "{file:settings.json}"],
          files: [
            {
              name: "settings.json",
              content: `${JSON.stringify(
                echoPolicy
                  ? { role: msg.params.role, policy: msg.params.policy }
                  : { role: msg.params.role },
              )}\n`,
            },
          ],
        },
        folder: [],
        unmapped: [],
      });
      return;
    case "installSkills":
      record(msg.method, msg.params);
      if (broken) return fail();
      reply({
        installed: msg.params.skills.map((/** @type {any} */ s) => s.name),
      });
      return;
    case "list":
      reply({ sessions: [{ ref: { id: "ref-1" }, liveness: "live" }] });
      return;
    case "shutdown":
      reply({});
      setTimeout(() => process.exit(0), 10);
      return;
    default:
      reply({});
  }
}
