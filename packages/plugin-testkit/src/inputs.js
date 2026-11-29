import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";

/**
 * Reads an optional YAML mapping; a missing file is `{}`.
 * @param {string} file
 * @returns {Record<string, any>}
 */
function readYamlMap(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT") return {};
    throw err;
  }
  const data = YAML.parse(text, { version: "1.2" });
  if (data === null || data === undefined) return {};
  if (typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`${file} must hold a mapping`);
  }
  return data;
}

/**
 * The kit's inputs from `<package>/test/` (contract-tests.md section 1):
 * `config.yaml` (`{<plugin id>: {...}}`), `secrets.yaml` (`{<name>: <value>}`)
 * and `scenarios.yaml` (section 4).
 * @param {string} pkgDir
 */
export function loadTestInputs(pkgDir) {
  const dir = path.join(pkgDir, "test");
  const secrets = readYamlMap(path.join(dir, "secrets.yaml"));
  for (const [name, value] of Object.entries(secrets)) {
    if (typeof value !== "string") {
      throw new Error(`test/secrets.yaml: ${name} must be a string`);
    }
  }
  return {
    config: readYamlMap(path.join(dir, "config.yaml")),
    secrets: /** @type {Record<string, string>} */ (secrets),
    scenarios: readYamlMap(path.join(dir, "scenarios.yaml")),
  };
}

/** @param {unknown} v */
function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Reads an optional JSON fixture file.
 * @param {string} file
 * @returns {any}
 */
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (/** @type {NodeJS.ErrnoException} */ (err).code === "ENOENT")
      return undefined;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${file}: ${/** @type {Error} */ (err).message}`);
  }
}

/**
 * Reads and checks the replay fixtures of one plugin (contract-tests.md
 * section 3): `http.json` and `exec.json` in `test/fixtures/<plugin id>/`.
 * @param {string} dir
 * @returns {{http: {interactions: any[]}, exec: {calls: any[]}}}
 */
export function loadFixtures(dir) {
  const httpFile = path.join(dir, "http.json");
  const execFile = path.join(dir, "exec.json");
  const http = readJson(httpFile) ?? { interactions: [] };
  const exec = readJson(execFile) ?? { calls: [] };

  const httpOk =
    isObject(http) &&
    Array.isArray(http.interactions) &&
    http.interactions.every(
      (/** @type {any} */ i) =>
        isObject(i) &&
        isObject(i.request) &&
        typeof i.request.method === "string" &&
        typeof i.request.url === "string" &&
        isObject(i.response) &&
        Number.isInteger(i.response.status) &&
        (i.response.headers === undefined || isObject(i.response.headers)) &&
        (i.delay_ms === undefined ||
          (Number.isInteger(i.delay_ms) && i.delay_ms >= 0)),
    );
  if (!httpOk) {
    throw new Error(
      `${httpFile}: expected {"interactions": [{request: {method, url, body?}, response: {status, headers?, body?}, delay_ms?}]}`,
    );
  }
  const execOk =
    isObject(exec) &&
    Array.isArray(exec.calls) &&
    exec.calls.every(
      (/** @type {any} */ c) =>
        isObject(c) &&
        Array.isArray(c.argv) &&
        c.argv.every((/** @type {unknown} */ a) => typeof a === "string") &&
        (c.exit === undefined || Number.isInteger(c.exit)) &&
        (c.stdout === undefined || typeof c.stdout === "string") &&
        (c.stderr === undefined || typeof c.stderr === "string"),
    );
  if (!execOk) {
    throw new Error(
      `${execFile}: expected {"calls": [{argv: [string], exit, stdout, stderr}]}`,
    );
  }
  return { http, exec };
}
