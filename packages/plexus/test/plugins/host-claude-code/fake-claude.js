// A fake `claude` for the HC-2 smoke script tests. It keeps its state under
// $HOME (USERPROFILE on Windows): session records and key files in
// .claude/sessions as Claude Code writes them (spikes/SP-3/FINDINGS.md 4.2),
// and its own files in fake-claude/: calls.jsonl (every argv), received.jsonl
// (every frame written to a session socket), stopped.json and mode.json
// ({"untrusted": true}, {"ignoreMessages": true} or {"slowLogs": true}).
// `--bg` starts a detached daemon process that listens on the session socket.

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { peerKeyFileName } from "../../../plugins/host-claude-code/src/plugin.js";

const SELF = fileURLToPath(import.meta.url);
const HOME = os.homedir();
const SESSIONS = path.join(HOME, ".claude", "sessions");
const OWN = path.join(HOME, "fake-claude");
const DAEMON_LIFETIME_MS = 90000;

/** @param {string} file @param {unknown} fallback */
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

/** @param {string} file @param {unknown} value */
function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value)}\n`);
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      const code = /** @type {any} */ (err).code;
      if (i >= 20 || !["EPERM", "EBUSY", "EACCES"].includes(code)) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/** @param {string} name @param {unknown} value */
function append(name, value) {
  fs.mkdirSync(OWN, { recursive: true });
  fs.appendFileSync(path.join(OWN, name), `${JSON.stringify(value)}\n`);
}

/** @param {number} pid */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return /** @type {any} */ (err).code === "EPERM";
  }
}

/** @returns {{file: string, record: any}[]} */
function records() {
  /** @type {string[]} */
  let names = [];
  try {
    names = fs.readdirSync(SESSIONS);
  } catch {
    // no sessions folder
  }
  return names
    .filter((n) => /^[0-9]+\.json$/.test(n))
    .map((n) => ({
      file: path.join(SESSIONS, n),
      record: readJson(path.join(SESSIONS, n), null),
    }))
    .filter((r) => r.record && Number.isSafeInteger(r.record.pid));
}

/** @param {string} id */
function findJob(id) {
  return records().find((r) => r.record.jobId === id) ?? null;
}

/** @param {string} text */
function fail(text) {
  process.stderr.write(`${text}\n`);
  process.exit(1);
}

function mode() {
  return readJson(path.join(OWN, "mode.json"), {});
}

/** @param {string[]} args */
async function background(args) {
  const name = args[args.indexOf("--name") + 1] ?? "unnamed";
  const dash = args.indexOf("--");
  const prompt = dash >= 0 ? args.slice(dash + 1).join(" ") : "";
  if (mode().untrusted)
    fail(
      `Workspace not trusted. Run \`claude\` in ${process.cwd()} once and accept the trust prompt, then retry.`,
    );
  const count = readJson(path.join(OWN, "count.json"), 0) + 1;
  fs.mkdirSync(OWN, { recursive: true });
  writeJson(path.join(OWN, "count.json"), count);
  const jobId = (0xc0de0000 + count).toString(16);
  const child = spawn(
    process.execPath,
    [SELF, "__daemon", jobId, name, process.cwd(), prompt],
    { detached: true, stdio: "ignore", windowsHide: true },
  );
  child.unref();
  for (let i = 0; i < 200 && !findJob(jobId); i++)
    await new Promise((r) => setTimeout(r, 25));
  if (!findJob(jobId)) fail("the fake session did not start");
  process.stdout.write(
    `backgrounded \u00b7 ${jobId} \u00b7 ${name}\n  claude stop ${jobId}    stop this session\n`,
  );
}

/** @param {string[]} args */
function daemon([jobId, name, cwd, prompt]) {
  const pid = process.pid;
  const socketPath =
    process.platform === "win32"
      ? `\\\\.\\pipe\\fake-cc-${pid}`
      : path.join(os.tmpdir(), `fcc-${pid}.sock`);
  const file = path.join(SESSIONS, `${pid}.json`);
  let marker = 1;
  /** @type {Record<string, unknown>} */
  const record = {
    pid,
    sessionId: `${jobId}-0000-4000-8000-000000000000`,
    cwd,
    name,
    jobId,
    messagingSocketPath: socketPath,
    status: "busy",
    statusUpdatedAt: marker,
    kind: "bg",
  };
  /** @param {string} status */
  const setStatus = (status) => {
    marker += 1;
    writeJson(file, { ...record, status, statusUpdatedAt: marker });
  };
  const token = `fake-token-${pid}`;
  const ignore = Boolean(mode().ignoreMessages);
  if (process.platform !== "win32") fs.rmSync(socketPath, { force: true });
  const server = net.createServer((sock) => {
    let data = "";
    sock.setEncoding("utf8");
    sock.on("data", (d) => {
      data += d;
    });
    sock.on("end", () => {
      const lines = data.split("\n").filter(Boolean);
      append("received.jsonl", { jobId, lines });
      /** @type {any[]} */
      const frames = lines.map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      });
      const [auth, user] = frames;
      if (
        auth?.type === "auth" &&
        auth.token === token &&
        user?.type === "user" &&
        !ignore
      ) {
        setStatus("busy");
        setTimeout(() => setStatus("idle"), 200);
      }
      sock.end();
    });
    sock.on("error", () => {});
  });
  server.listen(socketPath, () => {
    fs.mkdirSync(SESSIONS, { recursive: true });
    writeJson(path.join(SESSIONS, peerKeyFileName(pid, socketPath)), {
      peerToken: token,
    });
    writeJson(file, record);
    append("prompts.jsonl", { jobId, prompt });
    setTimeout(() => setStatus("idle"), 300);
  });
  setTimeout(() => process.exit(0), DAEMON_LIFETIME_MS).unref();
  setInterval(() => {}, 1000);
}

/** @param {string[]} args */
function agents(args) {
  const all = args.includes("--all");
  const out = [];
  for (const { record } of records()) {
    if (!alive(record.pid)) continue;
    if (record.jobId)
      out.push({
        pid: record.pid,
        id: record.jobId,
        cwd: record.cwd,
        kind: "background",
        sessionId: record.sessionId,
        name: record.name,
        status: record.status,
        state: "working",
      });
    else
      out.push({
        pid: record.pid,
        id: String(record.sessionId).slice(0, 8),
        cwd: record.cwd,
        kind: "interactive",
        sessionId: record.sessionId,
        name: record.name,
        status: record.status ?? "idle",
      });
  }
  if (all) out.push(...readJson(path.join(OWN, "stopped.json"), []));
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

/** @param {string} id */
function stop(id) {
  const job = findJob(id);
  if (!job) fail(`No session matching '${id}'. Run 'claude agents' to list.`);
  const { record } = /** @type {{file: string, record: any}} */ (job);
  try {
    process.kill(record.pid);
  } catch {
    // already gone
  }
  for (const n of fs.readdirSync(SESSIONS))
    if (n.startsWith(`${record.pid}.`))
      fs.rmSync(path.join(SESSIONS, n), { force: true });
  if (process.platform !== "win32")
    fs.rmSync(record.messagingSocketPath, { force: true });
  const stopped = readJson(path.join(OWN, "stopped.json"), []);
  stopped.push({
    id: record.jobId,
    kind: "background",
    sessionId: record.sessionId,
    name: record.name,
    state: "stopped",
  });
  writeJson(path.join(OWN, "stopped.json"), stopped);
  process.stdout.write(`stopped ${id}\n`);
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "__daemon") return daemon(args.slice(1));
  append("calls.jsonl", args);
  if (args[0] === "rm" || args.some((a) => a.startsWith("--force")))
    fail("forbidden");
  if (args[0] === "--version") {
    process.stdout.write("9.9.9 (Fake Claude)\n");
    return;
  }
  if (args.includes("--bg")) return background(args);
  if (args[0] === "agents") return agents(args);
  if (args[0] === "stop") return stop(args[1]);
  if (args[0] === "logs") {
    if (mode().slowLogs) {
      // A grandchild holds the output pipes, as node.exe does under claude.cmd.
      spawn(process.execPath, ["-e", "setTimeout(() => {}, 15000)"], {
        stdio: "inherit",
        windowsHide: true,
      });
      await new Promise((r) => setTimeout(r, 15000));
    }
    process.stdout.write(`fake log for ${args[1]}\n`);
    return;
  }
  fail(`fake claude: unknown command ${args.join(" ")}`);
}

await main();
