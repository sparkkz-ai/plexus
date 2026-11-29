// Preloaded into entry.node plugins with `--import` while the kit runs them.
// It reports, as JSON lines on file descriptor 3, every HTTP request, every
// command, every file write and every read of the data folder's .plexus/
// (contract-tests.md P2, A4, A5, H4, R6), and the calls plexus-plugin-sdk
// replays from fixtures (marked `replayed`). In replay mode requests and commands are
// refused, so a contract run never reaches the network or runs a command.

import childProcess from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const params = new URL(import.meta.url).searchParams;
const dataDirs = params.getAll("data").map((d) => path.resolve(d));
const block = params.get("block") !== "0";
const FD = 3;
const writeSync = fs.writeSync;

/** @param {Record<string, unknown>} event */
function report(event) {
  try {
    writeSync(FD, `${JSON.stringify(event)}\n`);
  } catch {
    // No kit channel: run outside the kit.
  }
}

/** @param {unknown} p */
function toPath(p) {
  if (typeof p === "string") return path.resolve(p);
  if (p instanceof URL) return fileURLToPath(p);
  if (Buffer.isBuffer(p)) return path.resolve(p.toString());
  return null;
}

/** @param {string} p @param {string} dir */
function inside(p, dir) {
  const rel = path.relative(dir, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** @param {unknown} p */
function checkRead(p) {
  const abs = toPath(p);
  if (!abs) return;
  if (dataDirs.some((d) => inside(abs, path.join(d, ".plexus")))) {
    report({ type: "read_plexus", path: abs });
  }
}

/** @param {unknown} p */
function checkWrite(p) {
  const abs = toPath(p);
  if (!abs) return;
  if (dataDirs.some((d) => inside(abs, d)))
    report({ type: "write_data", path: abs });
  else report({ type: "write", path: abs });
}

/** @param {unknown} flags */
function isWriteFlag(flags) {
  if (typeof flags === "number") {
    const c = fs.constants;
    return (
      (flags & (c.O_WRONLY | c.O_RDWR | c.O_CREAT | c.O_APPEND | c.O_TRUNC)) !==
      0
    );
  }
  return typeof flags === "string" && /[wa+]/.test(flags);
}

/**
 * @param {any} target
 * @param {string} name
 * @param {(args: any[]) => void} inspect
 */
function wrap(target, name, inspect) {
  const original = target[name];
  if (typeof original !== "function") return;
  target[name] = function monitored(/** @type {any[]} */ ...args) {
    inspect(args);
    return original.apply(this, args);
  };
}

const readFirst = (/** @type {any[]} */ a) => checkRead(a[0]);
const writeFirst = (/** @type {any[]} */ a) => checkWrite(a[0]);
const writeTwo = (/** @type {any[]} */ a) => {
  checkWrite(a[0]);
  checkWrite(a[1]);
};
const copy = (/** @type {any[]} */ a) => {
  checkRead(a[0]);
  checkWrite(a[1]);
};
const open = (/** @type {any[]} */ a) => {
  if (isWriteFlag(a[1])) checkWrite(a[0]);
  else checkRead(a[0]);
};
const stream = (/** @type {any[]} */ a) => {
  const flags = typeof a[1] === "object" && a[1] ? a[1].flags : undefined;
  if (isWriteFlag(flags)) checkWrite(a[0]);
  else checkRead(a[0]);
};

/** @type {Record<string, (args: any[]) => void>} */
const FS = {
  readFile: readFirst,
  readdir: readFirst,
  opendir: readFirst,
  open,
  writeFile: writeFirst,
  appendFile: writeFirst,
  mkdir: writeFirst,
  mkdtemp: writeFirst,
  rm: writeFirst,
  rmdir: writeFirst,
  unlink: writeFirst,
  truncate: writeFirst,
  chmod: writeFirst,
  utimes: writeFirst,
  rename: writeTwo,
  symlink: (a) => checkWrite(a[1]),
  link: (a) => checkWrite(a[1]),
  copyFile: copy,
  cp: copy,
};
for (const [name, inspect] of Object.entries(FS)) {
  wrap(fs, name, inspect);
  wrap(fs, `${name}Sync`, inspect);
  wrap(fs.promises, name, inspect);
}
wrap(fs, "createWriteStream", (a) => checkWrite(a[0]));
wrap(fs, "createReadStream", stream);

/** @param {string} kind */
function refused(kind) {
  const err = new Error(`${kind} refused by the contract kit (replay mode)`);
  /** @type {any} */ (err).code = "ECONNREFUSED";
  return err;
}

/** @param {any} input @param {any} [init] */
function describeFetch(input, init) {
  const url =
    typeof input === "string" || input instanceof URL
      ? String(input)
      : input?.url;
  const method = (init?.method ?? input?.method ?? "GET").toUpperCase();
  return { method, url };
}

const realFetch = globalThis.fetch;
if (typeof realFetch === "function") {
  globalThis.fetch = /** @type {typeof fetch} */ (
    (input, init) => {
      report({ type: "http", ...describeFetch(input, init) });
      if (block) return Promise.reject(refused("fetch"));
      return realFetch(input, init);
    }
  );
}

/** @param {string} scheme @param {any[]} args */
function describeRequest(scheme, args) {
  const [a, b] = args;
  if (typeof a === "string" || a instanceof URL) {
    return { method: (b?.method ?? "GET").toUpperCase(), url: String(a) };
  }
  const host = a?.hostname ?? a?.host ?? "localhost";
  return {
    method: (a?.method ?? "GET").toUpperCase(),
    url: `${scheme}://${host}${a?.path ?? "/"}`,
  };
}

for (const [mod, scheme] of /** @type {const} */ ([
  [http, "http"],
  [https, "https"],
])) {
  for (const name of ["request", "get"]) {
    const original = /** @type {any} */ (mod)[name];
    /** @type {any} */ (mod)[name] = function monitored(
      /** @type {any[]} */ ...args
    ) {
      report({ type: "http", ...describeRequest(scheme, args) });
      if (block) throw refused(`${scheme} request`);
      return original.apply(this, args);
    };
  }
}

for (const name of [
  "spawn",
  "spawnSync",
  "exec",
  "execSync",
  "execFile",
  "execFileSync",
  "fork",
]) {
  const original = /** @type {any} */ (childProcess)[name];
  /** @type {any} */ (childProcess)[name] = function monitored(
    /** @type {any[]} */ ...args
  ) {
    const [file, rest] = args;
    const argv =
      name === "exec" || name === "execSync"
        ? [String(file)]
        : [String(file), ...(Array.isArray(rest) ? rest.map(String) : [])];
    const options = args
      .slice(1)
      .find((a) => a && typeof a === "object" && !Array.isArray(a));
    report({ type: "exec", argv, env: options?.env ?? process.env });
    if (block) throw refused("command");
    return original.apply(this, args);
  };
}

// plexus-plugin-sdk reports the calls it replays from fixtures here; the
// key and the event shape are private to the kit and the SDK.
/** @type {any} */ (globalThis)[Symbol.for("plexus.testkit.monitor")] = report;

syncBuiltinESMExports();
