// The secret store (data `config.md` section 7): service `plexus`, account
// `user-token` for the user credential and `secret:<name>` for integration
// secrets, in the OS store of the platform. Integration secrets fall back to
// `PLEXUS_SECRET_<NAME>`; the user credential never does.
//
// Values are kept as short ASCII items so every OS tool handles them the same
// way: printable ASCII is stored as is, anything else as `pxb64:<base64>`, and
// a value too long for one item as `pxchunk:<n>` with its base64 split over
// `<account>#1` … `<account>#<n>`.

import { CommandError } from "../registry/errors.js";
import {
  keychainBackend,
  refused,
  runProcess,
  secretServiceBackend,
  wincredBackend,
} from "./backends.js";
import { knownSecrets } from "./redact.js";

export const SERVICE = "plexus";
export const USER_TOKEN = "user-token";

const ACCOUNT = /^(user-token|secret:[a-z][a-z0-9_]{0,63})$/;
const VERBATIM = /^[\x21-\x7e]+$/;
const ARMOR = "pxb64:";
const CHUNKED = "pxchunk:";

/**
 * @typedef {import("./backends.js").Backend} Backend
 * @typedef {import("./backends.js").BackendName | "env"} StoreBackend
 *
 * @typedef {object} SecretStore
 * @property {StoreBackend} backend The OS store of the platform, or `env`
 *   when the platform has none.
 * @property {(account: string) => Promise<string | null>} get
 * @property {(account: string, value: string) => Promise<void>} set Throws
 *   `unavailable` when the OS store refuses or is missing.
 * @property {(account: string) => Promise<void>} delete
 * @property {(account: string) => Promise<boolean>} has Whether the OS store
 *   holds the account, without reading its value where the OS allows.
 * @property {(account: string) => Promise<{present: boolean, backend: StoreBackend}>} status
 *   Where the account's value comes from, for `secret.list`.
 */

/** @param {string} name */
export const secretAccount = (name) => `secret:${name}`;

/** @param {string} name */
export const envName = (name) => `PLEXUS_SECRET_${name.toUpperCase()}`;

/** @param {string} account */
function check(account) {
  if (typeof account !== "string" || !ACCOUNT.test(account)) {
    throw new CommandError("invalid", "Not a secret store account name.");
  }
}

/** @param {string} value @param {number} max */
function encode(value, max) {
  if (
    VERBATIM.test(value) &&
    !value.startsWith(ARMOR) &&
    !value.startsWith(CHUNKED) &&
    value.length <= max
  ) {
    return { main: value, parts: [] };
  }
  const b64 = Buffer.from(value, "utf8").toString("base64");
  if (ARMOR.length + b64.length <= max) {
    return { main: `${ARMOR}${b64}`, parts: [] };
  }
  /** @type {string[]} */
  const parts = [];
  for (let i = 0; i < b64.length; i += max) parts.push(b64.slice(i, i + max));
  return { main: `${CHUNKED}${parts.length}`, parts };
}

/** @param {string | null | undefined} main */
function partCount(main) {
  if (!main?.startsWith(CHUNKED)) return 0;
  const n = Number(main.slice(CHUNKED.length));
  return Number.isInteger(n) && n > 0 ? n : 0;
}

/** @param {string} account @param {number} i */
const part = (account, i) => `${account}#${i}`;

/** @param {unknown} err */
const isAbsent = (err) => /** @type {any} */ (err)?.absent === true;

/**
 * @param {object} [o]
 * @param {NodeJS.Platform} [o.platform]
 * @param {Record<string, string | undefined>} [o.env] Read for
 *   `PLEXUS_SECRET_<NAME>` and passed to the OS tools.
 * @param {string} [o.service] Tests use a `plexus-test-` service.
 * @param {import("./backends.js").Run} [o.run]
 * @param {import("./redact.js").Redactor} [o.redactor] Learns every value
 *   read or written; defaults to the shared `knownSecrets`.
 * @returns {SecretStore}
 */
export function createSecretStore(o = {}) {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const service = o.service ?? SERVICE;
  const redactor = o.redactor ?? knownSecrets;
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(service)) {
    throw new Error(`invalid secret store service ${service}`);
  }
  const deps = { service, run: o.run ?? runProcess, env };
  /** @type {Backend | null} */
  const os =
    platform === "darwin"
      ? keychainBackend(deps)
      : platform === "win32"
        ? wincredBackend(deps)
        : platform === "linux"
          ? secretServiceBackend(deps)
          : null;

  /** @param {string} account */
  const fromEnv = (account) => {
    if (!account.startsWith("secret:")) return null;
    const value = env[envName(account.slice("secret:".length))];
    return typeof value === "string" && value.length > 0 ? value : null;
  };

  /** @param {string} account @returns {Promise<string | null>} */
  const readMain = async (account) => {
    if (!os) throw Object.assign(new Error("no OS store"), { absent: true });
    const [r] = await os.batch([{ op: "read", account }]);
    return r.value ?? null;
  };

  /**
   * Whether the OS store holds the account; `absent` when there is none.
   * @param {string} account
   * @returns {Promise<"found" | "missing" | "absent">}
   */
  const probe = async (account) => {
    if (!os) return "absent";
    try {
      const [r] = await os.batch([{ op: "exists", account }]);
      return r.found === true ? "found" : "missing";
    } catch (err) {
      if (isAbsent(err)) return "absent";
      throw err;
    }
  };

  /** @param {string} account @param {string} main */
  const decode = async (account, main) => {
    if (!os) throw refused();
    if (main.startsWith(ARMOR)) {
      return Buffer.from(main.slice(ARMOR.length), "base64").toString("utf8");
    }
    const n = partCount(main);
    if (n === 0) return main;
    const parts = await os.batch(
      Array.from({ length: n }, (_, i) => ({
        op: /** @type {const} */ ("read"),
        account: part(account, i + 1),
      })),
    );
    if (parts.some((p) => typeof p.value !== "string")) {
      throw new CommandError(
        "unavailable",
        "The OS secret store entry is incomplete; set the secret again.",
      );
    }
    return Buffer.from(parts.map((p) => p.value).join(""), "base64").toString(
      "utf8",
    );
  };

  /** @type {SecretStore} */
  const store = {
    backend: os ? os.name : "env",

    async get(account) {
      check(account);
      /** @type {string | null} */
      let value;
      try {
        const main = await readMain(account);
        value = main === null ? null : await decode(account, main);
      } catch (err) {
        const fallback = fromEnv(account);
        if (fallback !== null) {
          redactor.add(fallback);
          return fallback;
        }
        if (isAbsent(err)) return null;
        throw err;
      }
      value ??= fromEnv(account);
      if (value !== null) redactor.add(value);
      return value;
    },

    async set(account, value) {
      check(account);
      redactor.add(value);
      if (!os) throw refused();
      let old;
      try {
        old = await readMain(account);
      } catch (err) {
        if (isAbsent(err)) throw refused();
        throw err;
      }
      const { main, parts } = encode(value, os.maxItem);
      /** @type {import("./backends.js").Op[]} */
      const ops = parts.map((p, i) => ({
        op: "write",
        account: part(account, i + 1),
        value: p,
      }));
      ops.push({ op: "write", account, value: main });
      for (let i = parts.length + 1; i <= partCount(old); i++) {
        ops.push({ op: "delete", account: part(account, i) });
      }
      await os.batch(ops);
    },

    async delete(account) {
      check(account);
      let old;
      try {
        old = await readMain(account);
      } catch (err) {
        if (isAbsent(err)) return;
        throw err;
      }
      if (old === null || !os) return;
      /** @type {import("./backends.js").Op[]} */
      const ops = [];
      for (let i = 1; i <= partCount(old); i++) {
        ops.push({ op: "delete", account: part(account, i) });
      }
      ops.push({ op: "delete", account });
      await os.batch(ops);
    },

    async has(account) {
      check(account);
      return (await probe(account)) === "found";
    },

    async status(account) {
      check(account);
      /** @type {"found" | "missing" | "absent"} */
      let where;
      try {
        where = await probe(account);
      } catch (err) {
        if (fromEnv(account) === null) throw err;
        where = "absent";
      }
      if (os && where === "found") return { present: true, backend: os.name };
      if (fromEnv(account) !== null) return { present: true, backend: "env" };
      return {
        present: false,
        backend: os && where !== "absent" ? os.name : "env",
      };
    },
  };
  return store;
}
