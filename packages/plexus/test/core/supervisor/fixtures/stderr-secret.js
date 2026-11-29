// S7 fixture: runs integration-fake unchanged, and when `init` arrives writes
// the `token` secret's value to stderr, as a plain line, as a JSON log line and
// split across two writes; and the multi-line `cert` secret across two lines.
// On `refs.parse` of "LEAK" it writes the token to stdout, which is a crash.

import { StringDecoder } from "node:string_decoder";

// The fake attaches its stdin reader first: a listener attached before the
// import would put stdin into flowing mode, and on some Node versions the
// `describe` chunk would be emitted before the fake was listening.
await import(
  new URL(
    "../../../../../plugin-testkit/fakes/integration-fake/plugin.js",
    import.meta.url,
  ).href
);

let token = "";
// No setEncoding: the fake reads stdin as Buffers.
const decoder = new StringDecoder("utf8");
let buffer = "";
process.stdin.on("data", (/** @type {Buffer} */ chunk) => {
  buffer += decoder.write(chunk);
  let at = buffer.indexOf("\n");
  while (at >= 0) {
    const line = buffer.slice(0, at);
    buffer = buffer.slice(at + 1);
    at = buffer.indexOf("\n");
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg?.method === "init") onInit(msg.params?.secrets ?? {});
    if (msg?.method === "refs.parse" && msg.params?.text === "LEAK") {
      process.stdout.write(`${token}\n`);
    }
  }
});

/** @param {Record<string, string>} secrets */
function onInit(secrets) {
  token = secrets.token;
  process.stderr.write(`token is ${token}\n`);
  process.stderr.write(
    `${JSON.stringify({ level: "info", msg: `using ${token}` })}\n`,
  );
  if (typeof secrets.cert === "string") {
    process.stderr.write(`cert ${secrets.cert} cert end\n`);
  }
  process.stderr.write(`split ${token.slice(0, 6)}`);
  setTimeout(() => process.stderr.write(`${token.slice(6)} end\n`), 50);
}
