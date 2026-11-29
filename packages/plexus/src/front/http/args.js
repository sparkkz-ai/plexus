// Command args from a query string or a JSON body (spec/api/http.md 1.1, 1.2).

/** Largest request body, in bytes: 5 MB. */
export const MAX_BODY_BYTES = 5000000;

/**
 * Thrown when a request's args cannot be read. `status` is the HTTP status;
 * the code is always `usage`.
 */
export class ArgsError extends Error {
  /**
   * @param {number} status
   * @param {string} message
   */
  constructor(status, message) {
    super(message);
    this.name = "ArgsError";
    this.status = status;
  }
}

/**
 * Follows `$ref`s into the registry's `$defs`.
 * @param {any} schema
 * @param {Record<string, any>} defs
 * @returns {any}
 */
function resolve(schema, defs) {
  let s = schema;
  for (let i = 0; i < 32 && s && typeof s.$ref === "string"; i += 1) {
    const m = /^#\/\$defs\/(.+)$/.exec(s.$ref);
    if (!m) break;
    s = defs[m[1]];
  }
  return s;
}

/**
 * Whether a top-level arg's schema type is `string`, so its query value is
 * taken as it is rather than parsed as JSON. An arg the schema does not name
 * is kept as a string; step 5 refuses it.
 * @param {any} argsSchema The command's `args`.
 * @param {string} name
 * @param {Record<string, any>} defs
 */
function isStringArg(argsSchema, name, defs) {
  const props = argsSchema?.properties;
  if (!props || !Object.hasOwn(props, name)) return true;
  const s = resolve(props[name], defs);
  return s?.type === "string";
}

/**
 * Reads args from a query string. Each top-level arg is one parameter;
 * values of non-string args are JSON text.
 * @param {URLSearchParams} params
 * @param {any} argsSchema The command's `args`, or undefined for an unknown
 *   command.
 * @param {Record<string, any>} defs The registry's `$defs`.
 * @returns {Record<string, unknown>}
 */
export function queryArgs(params, argsSchema, defs) {
  /** @type {Record<string, unknown>} */
  const out = {};
  for (const [name, value] of params) {
    if (Object.hasOwn(out, name)) {
      throw new ArgsError(400, `The parameter ${name} is repeated.`);
    }
    if (isStringArg(argsSchema, name, defs)) {
      out[name] = value;
      continue;
    }
    try {
      out[name] = JSON.parse(value);
    } catch {
      throw new ArgsError(400, `The parameter ${name} is not valid JSON.`);
    }
  }
  return out;
}

/**
 * Whether a `Content-Type` value is `application/json`, with or without
 * parameters.
 * @param {string} value
 */
function isJsonType(value) {
  return value.split(";")[0].trim().toLowerCase() === "application/json";
}

/**
 * Reads a JSON body. An empty body means `{}`. The whole body is read even
 * when it is too large, so the client sees the 413 rather than a reset.
 * @param {import("node:http").IncomingMessage} req
 * @param {number} [limit]
 * @returns {Promise<unknown>}
 */
export async function bodyArgs(req, limit = MAX_BODY_BYTES) {
  const type = req.headers["content-type"];
  /** @type {Buffer[]} */
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= limit) chunks.push(chunk);
    else chunks.length = 0;
  }
  if (size > limit) {
    throw new ArgsError(413, "The request body is larger than 5 MB.");
  }
  if (type !== undefined && !isJsonType(type)) {
    throw new ArgsError(415, "The request body must be application/json.");
  }
  if (size === 0) return {};
  if (type === undefined) {
    throw new ArgsError(415, "The request body must be application/json.");
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks),
    );
  } catch {
    throw new ArgsError(400, "The request body is not valid UTF-8.");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ArgsError(400, "The request body is not valid JSON.");
  }
}
