// Set-up for the secret store tests: a process runner double that behaves like
// `/usr/bin/security`, `powershell.exe` with the credential script, and
// `secret-tool`, over an in-memory item map, recording every call.

import {
  createInvoke,
  createTestCredentialSource,
} from "../../../src/core/registry/index.js";
import { createHandlers } from "../../../src/core/server/handlers.js";
import { createIdGenerator } from "../../helpers/index.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openWriteHarness } from "../store/write/harness.js";

/** Bounds every test, so a stuck wait fails instead of hanging. */
export const OPTS = { timeout: 60000 };

/** `security -i` reads lines into a 4096-byte buffer (measured on macOS). */
export const SECURITY_LINE_MAX = 4096;

/**
 * @typedef {{ file: string, args: string[], input: string, env: Record<string, string | undefined> }} RunCall
 * @typedef {{ code: number | null, stdout: string, stderr: string }} RunResult
 *
 * @typedef {object} FakeRunner
 * @property {(file: string, args: string[], opts?: { input?: string, env?: Record<string, string | undefined> }) => Promise<RunResult>} run
 * @property {RunCall[]} calls
 * @property {Map<string, string>} items Stored items keyed `<service>|<account>`
 *   (`|<service>/<account>` for the Windows target name).
 * @property {{ refuse: boolean, absent: boolean }} inject `refuse` makes every
 *   call fail as a locked store would (echoing its input on stderr, as
 *   `security -i` does); `absent` makes the executable missing.
 */

/** @param {string} file */
function kind(file) {
  if (file === "/usr/bin/security") return "keychain";
  if (file === "powershell.exe") return "wincred";
  if (file === "secret-tool") return "secret-service";
  throw new Error(`unexpected executable ${file}`);
}

/** @param {string[]} args @param {string} name */
const flag = (args, name) => args[args.indexOf(name) + 1];

/**
 * @returns {FakeRunner}
 */
export function createFakeRunner() {
  /** @type {Map<string, string>} */
  const items = new Map();
  /** @type {RunCall[]} */
  const calls = [];
  const inject = { refuse: false, absent: false };
  /** @param {string} service @param {string} account */
  const key = (service, account) => `${service}|${account}`;

  /** @param {string[]} args @param {string} input @returns {RunResult} */
  function security(args, input) {
    if (args[0] === "-i") {
      const lines = input.split("\n").filter((l) => l.length > 0);
      if (lines.length !== 1) throw new Error("one command per security -i");
      const line = lines[0];
      if (Buffer.byteLength(`${line}\n`) > SECURITY_LINE_MAX) {
        throw new Error("security -i line over its buffer: value cut short");
      }
      const words = line.split(" ");
      if (words[0] !== "add-generic-password" || !words.includes("-U")) {
        return { code: 1, stdout: "", stderr: "unknown command" };
      }
      const hex = flag(words, "-X");
      if (!/^([0-9a-f]{2})+$/.test(hex)) {
        return { code: 2, stdout: "", stderr: "bad hex" };
      }
      items.set(
        key(flag(words, "-s"), flag(words, "-a")),
        Buffer.from(hex, "hex").toString("utf8"),
      );
      return { code: 0, stdout: "", stderr: "" };
    }
    const k = key(flag(args, "-s"), flag(args, "-a"));
    if (args[0] === "find-generic-password") {
      if (!items.has(k)) return { code: 44, stdout: "", stderr: "not found" };
      return args.includes("-w")
        ? { code: 0, stdout: `${items.get(k)}\n`, stderr: "" }
        : { code: 0, stdout: 'class: "genp"\n', stderr: "" };
    }
    if (args[0] === "delete-generic-password") {
      if (!items.delete(k))
        return { code: 44, stdout: "", stderr: "not found" };
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unknown command" };
  }

  /** @param {string} input @returns {RunResult} */
  function powershell(input) {
    const req = JSON.parse(input);
    const results = req.ops.map(
      (/** @type {{op: string, target: string, value?: string}} */ op) => {
        const k = `|${op.target}`;
        if (op.op === "read")
          return items.has(k)
            ? { found: true, value: items.get(k) }
            : { found: false };
        if (op.op === "exists") return { found: items.has(k) };
        if (op.op === "write") {
          const value = /** @type {string} */ (op.value);
          if (Buffer.byteLength(value) > 2560) return { error: 1783 };
          items.set(k, value);
          return {};
        }
        if (op.op === "delete") {
          items.delete(k);
          return {};
        }
        throw new Error(`unexpected op ${op.op}`);
      },
    );
    return {
      code: 0,
      stdout: `${JSON.stringify({ results })}\r\n`,
      stderr: "",
    };
  }

  /** @param {string[]} args @param {string} input @returns {RunResult} */
  function secretTool(args, input) {
    const k = key(flag(args, "service"), flag(args, "account"));
    if (args[0] === "store") {
      items.set(k, input);
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "lookup") {
      return items.has(k)
        ? { code: 0, stdout: /** @type {string} */ (items.get(k)), stderr: "" }
        : { code: 1, stdout: "", stderr: "" };
    }
    if (args[0] === "clear") {
      items.delete(k);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "usage" };
  }

  return {
    calls,
    items,
    inject,
    async run(file, args, opts = {}) {
      const input = opts.input ?? "";
      calls.push({ file, args: [...args], input, env: { ...opts.env } });
      if (inject.absent) {
        throw Object.assign(new Error(`spawn ${file} ENOENT`), {
          code: "ENOENT",
        });
      }
      if (inject.refuse) {
        return {
          code: 51,
          stdout: "",
          stderr: `refused: ${input} ${args.join(" ")}`,
        };
      }
      const k = kind(file);
      if (k === "keychain") return security(args, input);
      if (k === "wincred") return powershell(input);
      return secretTool(args, input);
    },
  };
}

/**
 * The stored item keys for `account`: the entry itself and its parts.
 * @param {Map<string, string>} items @param {string} account
 */
export function storedFor(items, account) {
  return [...items.keys()].filter((k) => {
    const acct = k.slice(k.lastIndexOf("|") + 1).replace(/^[^/]*\//, "");
    return acct === account || acct.startsWith(`${account}#`);
  });
}

export const TOKENS = Object.freeze({
  user: "tok-user",
  agent: "tok-agent",
});

/**
 * `invoke` over the real handler table, with the secret commands wired to
 * `store` and the write path of a temporary data folder.
 * @param {import("node:test").TestContext} t
 * @param {object} options
 * @param {any} options.store
 * @param {{id: string, secrets: string[]}[]} [options.packages]
 */
export async function openSecretsHarness(t, options) {
  const w = await openWriteHarness(t);
  const idGen = createIdGenerator({ clock: w.clock, seed: 7000000 });
  const agentSession = idGen.next();
  const credentials = createTestCredentialSource({
    tokens: new Map([
      [TOKENS.user, { credential: "user" }],
      [
        TOKENS.agent,
        { credential: "agent", session: agentSession, role: "orchestrator" },
      ],
    ]),
    sessions: new Map([[agentSession, { state: "live" }]]),
  });
  /** @type {string[]} */
  const restarted = [];
  const supervisor = {
    ...fakeSupervisor({}),
    async secretChanged(/** @type {string} */ name) {
      restarted.push(name);
    },
  };
  const packages = {
    ...fakePackages(),
    "package.list": async () => ({
      packages: (options.packages ?? []).map((p) => ({
        id: p.id,
        version: "1.0.0",
        source: p.id,
        plugins: [p.id],
        secrets: p.secrets,
        installed: "2026-01-01T00:00:00Z",
      })),
    }),
  };
  const handlers = createHandlers({
    registry: LOADED,
    supervisor,
    packages,
    secrets: { store: options.store },
  });
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const invoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    ids: () => idGen.next(),
    log: (message, error) => logged.push({ message, error }),
  });
  return {
    w,
    logged,
    restarted,
    /** @param {string} name @param {unknown} input @param {keyof typeof TOKENS} [who] */
    call(name, input, who = "user") {
      return invoke(name, input, { transport: "http", token: TOKENS[who] });
    },
    /** @returns {any[]} */
    events: () =>
      w
        .all("SELECT type, actor, data FROM events ORDER BY seq")
        .map((e) => ({ ...e, data: JSON.parse(e.data) })),
  };
}
