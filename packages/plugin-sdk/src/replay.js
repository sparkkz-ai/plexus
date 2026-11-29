import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";

/**
 * Redacts secret values from a string, replacing occurrences with [secret:<name>].
 * Longest secret values are replaced first to prevent substring corruption.
 *
 * @param {string} str
 * @param {Record<string, unknown> | null | undefined} secrets
 * @returns {string}
 */
export function redactString(str, secrets) {
  if (typeof str !== "string" || !secrets) {
    return str;
  }

  const entries = Object.entries(secrets).filter(
    ([, val]) => typeof val === "string" && val.length > 0,
  );
  if (entries.length === 0) {
    return str;
  }

  // Sort by length descending
  entries.sort(
    (a, b) =>
      /** @type {string} */ (b[1]).length - /** @type {string} */ (a[1]).length,
  );

  let result = str;
  for (const [name, val] of entries) {
    result = result.replaceAll(/** @type {string} */ (val), `[secret:${name}]`);
  }
  return result;
}

/**
 * Recursively redacts secrets in strings, arrays, and objects.
 *
 * @param {any} value
 * @param {Record<string, unknown> | null | undefined} secrets
 * @returns {any}
 */
export function redactSecrets(value, secrets) {
  if (!secrets || value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactString(value, secrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactSecrets(item, secrets));
  }
  if (typeof value === "object") {
    /** @type {Record<string, any>} */
    const copy = {};
    for (const [k, v] of Object.entries(value)) {
      copy[k] = redactSecrets(v, secrets);
    }
    return copy;
  }
  return value;
}

/**
 * Expands [secret:<name>] placeholders back to actual secret values.
 *
 * @param {string} str
 * @param {Record<string, unknown> | null | undefined} secrets
 * @returns {string}
 */
export function expandSecrets(str, secrets) {
  if (typeof str !== "string" || !secrets) {
    return str;
  }
  let result = str;
  for (const [name, val] of Object.entries(secrets)) {
    if (typeof val === "string") {
      result = result.replaceAll(`[secret:${name}]`, val);
    }
  }
  return result;
}

/**
 * Deep equality check for primitives, arrays, and plain objects.
 *
 * @param {any} a
 * @param {any} b
 * @returns {boolean}
 */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (
    a === null ||
    b === null ||
    typeof a !== "object" ||
    typeof b !== "object"
  ) {
    return false;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    return false;
  }
  if (Array.isArray(a)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }

  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;

  for (const key of keysA) {
    if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

/**
 * Creates an HTTP replay manager for the given replay directory.
 *
 * @param {string} replayDir
 * @param {Record<string, unknown>} secrets
 */
export function createHttpReplayManager(replayDir, secrets = {}) {
  const filePath = path.join(replayDir, "http.json");
  /** @type {Array<{ request: any, response: any, delay_ms?: number, _consumed?: boolean }>} */
  let interactions = [];

  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (Array.isArray(parsed?.interactions)) {
        interactions = parsed.interactions.map((item) => ({
          ...item,
          _consumed: false,
        }));
      }
    }
  } catch {
    interactions = [];
  }

  return {
    /**
     * Finds and consumes the next matching HTTP interaction in order.
     *
     * @param {string} method
     * @param {string} url
     * @param {any} [body]
     */
    match(method, url, body) {
      const reqMethod = (method || "GET").toUpperCase();
      const reqUrl = url.toString();

      let parsedReqBody = body;
      if (typeof body === "string") {
        try {
          parsedReqBody = JSON.parse(body);
        } catch {
          parsedReqBody = body;
        }
      }

      for (const item of interactions) {
        if (item._consumed) continue;

        const itemMethod = (item.request?.method || "GET").toUpperCase();
        if (itemMethod !== reqMethod) continue;

        const itemUrl = item.request?.url;
        const urlMatches =
          reqUrl === itemUrl ||
          redactString(reqUrl, secrets) === itemUrl ||
          reqUrl === expandSecrets(itemUrl, secrets);
        if (!urlMatches) continue;

        if (item.request?.body !== undefined) {
          const redactedReqBody = redactSecrets(parsedReqBody, secrets);
          const bodyMatches =
            deepEqual(parsedReqBody, item.request.body) ||
            deepEqual(redactedReqBody, item.request.body);
          if (!bodyMatches) continue;
        }

        item._consumed = true;
        return item;
      }

      return null;
    },
  };
}

/**
 * Creates an exec replay manager for the given replay directory.
 *
 * @param {string} replayDir
 * @param {Record<string, unknown>} secrets
 */
export function createExecReplayManager(replayDir, secrets = {}) {
  const filePath = path.join(replayDir, "exec.json");
  /** @type {Array<{ argv: string[], exit?: number, stdout?: string, stderr?: string, _consumed?: boolean }>} */
  let calls = [];

  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
      if (Array.isArray(parsed?.calls)) {
        calls = parsed.calls.map((c) => ({ ...c, _consumed: false }));
      }
    }
  } catch {
    calls = [];
  }

  return {
    /**
     * Finds and consumes the next matching exec call in order.
     *
     * @param {string[]} argv
     */
    match(argv) {
      for (const call of calls) {
        if (call._consumed) continue;
        if (!Array.isArray(call.argv) || call.argv.length !== argv.length)
          continue;

        let allMatch = true;
        for (let i = 0; i < argv.length; i++) {
          const expected = call.argv[i];
          const actual = argv[i];
          const argMatches =
            actual === expected ||
            redactString(actual, secrets) === expected ||
            actual === expandSecrets(expected, secrets);
          if (!argMatches) {
            allMatch = false;
            break;
          }
        }

        if (allMatch) {
          call._consumed = true;
          return call;
        }
      }

      return null;
    },
  };
}

/**
 * Records an HTTP interaction to <recordDir>/http.json with secret redaction.
 *
 * @param {string} recordDir
 * @param {any} interaction
 * @param {Record<string, unknown>} secrets
 */
export async function recordHttpInteraction(
  recordDir,
  interaction,
  secrets = {},
) {
  await fsp.mkdir(recordDir, { recursive: true });
  const filePath = path.join(recordDir, "http.json");

  let data = { interactions: [] };
  try {
    if (fs.existsSync(filePath)) {
      const raw = await fsp.readFile(filePath, "utf8");
      data = JSON.parse(raw);
      if (!Array.isArray(data.interactions)) {
        data.interactions = [];
      }
    }
  } catch {
    data = { interactions: [] };
  }

  const redacted = {
    request: {
      method: (interaction.request?.method || "GET").toUpperCase(),
      url: redactString(interaction.request?.url?.toString() || "", secrets),
      ...(interaction.request?.headers
        ? { headers: redactSecrets(interaction.request.headers, secrets) }
        : {}),
      ...(interaction.request?.body !== undefined
        ? { body: redactSecrets(interaction.request.body, secrets) }
        : {}),
    },
    response: {
      status: interaction.response?.status ?? 200,
      ...(interaction.response?.headers
        ? { headers: redactSecrets(interaction.response.headers, secrets) }
        : {}),
      body: redactSecrets(interaction.response?.body, secrets),
    },
    delay_ms: 0,
  };

  data.interactions.push(redacted);
  await fsp.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

/**
 * Records an exec call to <recordDir>/exec.json with secret redaction.
 *
 * @param {string} recordDir
 * @param {any} call
 * @param {Record<string, unknown>} secrets
 */
export async function recordExecCall(recordDir, call, secrets = {}) {
  await fsp.mkdir(recordDir, { recursive: true });
  const filePath = path.join(recordDir, "exec.json");

  let data = { calls: [] };
  try {
    if (fs.existsSync(filePath)) {
      const raw = await fsp.readFile(filePath, "utf8");
      data = JSON.parse(raw);
      if (!Array.isArray(data.calls)) {
        data.calls = [];
      }
    }
  } catch {
    data = { calls: [] };
  }

  const redacted = {
    argv: call.argv.map((arg) => redactString(arg, secrets)),
    exit: call.exit ?? 0,
    stdout: redactString(call.stdout ?? "", secrets),
    stderr: redactString(call.stderr ?? "", secrets),
  };

  data.calls.push(redacted);
  await fsp.writeFile(filePath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}
