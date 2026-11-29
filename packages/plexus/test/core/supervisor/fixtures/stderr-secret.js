// S7 fixture: runs integration-fake unchanged, and when `init` arrives writes
// the `token` secret's value to stderr, as a plain line and as a JSON log line.

// No setEncoding: the fake reads stdin as Buffers.
let buffer = "";
process.stdin.on("data", (/** @type {Buffer} */ chunk) => {
  buffer += chunk.toString("utf8");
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
    if (msg?.method === "init") {
      const token = msg.params?.secrets?.token;
      process.stderr.write(`token is ${token}\n`);
      process.stderr.write(
        `${JSON.stringify({ level: "info", msg: `using ${token}` })}\n`,
      );
    }
  }
});

await import(
  new URL(
    "../../../../../plugin-testkit/fakes/integration-fake/plugin.js",
    import.meta.url,
  ).href
);
