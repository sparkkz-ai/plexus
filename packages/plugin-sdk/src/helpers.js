// Small helpers every plugin needs: checking input, answering a failure and
// calling a rate-limited web API.

/** @param {unknown} v @returns {v is Record<string, any>} */
export const isObject = (v) =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** A string with something in it. @param {unknown} v @returns {v is string} */
export const isText = (v) => typeof v === "string" && v.length > 0;

/** @param {unknown} err */
export const errorText = (err) =>
  err instanceof Error ? err.message : String(err);

/** The first line that is not blank. @param {unknown} text */
export const firstLine = (text) =>
  String(text)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean) ?? "";

/**
 * A failure answer.
 * @param {string} code @param {string} reason @param {string} [field]
 * @returns {{ok: false, code: string, reason: string, field?: string}}
 */
export const fail = (code, reason, field) => ({
  ok: false,
  code,
  reason,
  ...(field === undefined ? {} : { field }),
});

/** @param {string} reason @param {string} [field] */
export const invalid = (reason, field) => fail("invalid", reason, field);

/** An ISO time to the second. @param {number} ms */
export const isoSecond = (ms) =>
  new Date(Math.floor(ms / 1000) * 1000).toISOString().replace(".000Z", "Z");

/**
 * The seconds a `Retry-After` header asks to wait, or null without one.
 * @param {{headers: Headers}} res
 */
export function retryAfterSeconds(res) {
  const after = Number(res.headers.get("retry-after"));
  return Number.isFinite(after) && after > 0 ? Math.ceil(after) : null;
}

/**
 * Maps `list` through `fn`, at most `limit` at a time, keeping input order.
 * Once `halt` holds for a result, no further item is started and the items
 * not started are undefined.
 * @template T, R
 * @overload
 * @param {T[]} list @param {number} limit @param {(v: T) => Promise<R>} fn
 * @returns {Promise<R[]>}
 */
/**
 * @template T, R
 * @overload
 * @param {T[]} list @param {number} limit @param {(v: T) => Promise<R>} fn
 * @param {(r: R) => boolean} halt
 * @returns {Promise<(R | undefined)[]>}
 */
/**
 * @param {any[]} list @param {number} limit
 * @param {(v: any) => Promise<any>} fn @param {(r: any) => boolean} [halt]
 */
export async function mapBounded(list, limit, fn, halt = () => false) {
  const out = new Array(list.length).fill(undefined);
  let next = 0;
  let halted = false;
  const worker = async () => {
    while (!halted && next < list.length) {
      const i = next++;
      out[i] = await fn(list[i]);
      if (halt(out[i])) halted = true;
    }
  };
  const workers = Math.min(limit, list.length);
  await Promise.all(Array.from({ length: workers }, worker));
  return out;
}

/**
 * The first error of `value` against an action's schema, in words a person
 * can act on. Knows the keywords action schemas use, not all of JSON Schema.
 * @param {any} schema
 * @param {unknown} value
 * @param {string} at The JSON pointer of `value`.
 * @param {Record<string, string>} [hints] What a value that does not match a
 *   pattern should be, by pattern: `must be an issue key like ABC-12`.
 * @returns {{reason: string, field: string} | null}
 */
export function schemaError(schema, value, at, hints = {}) {
  const bad = (/** @type {string} */ what, field = at) => ({
    reason: `${field} ${what}`,
    field,
  });
  if (schema.oneOf) {
    // The alternatives are a string and an object: the value's type picks one.
    const pick = schema.oneOf.find(
      (/** @type {any} */ s) =>
        (s.type === "string") === (typeof value === "string"),
    );
    return schemaError(pick, value, at, hints);
  }
  if (schema.not?.type === "null" && value === null)
    return bad("must not be null");
  if ("const" in schema && value !== schema.const)
    return bad(`must be ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.includes(value))
    return bad(`must be one of ${schema.enum.join(", ")}`);
  switch (schema.type) {
    case "object": {
      if (!isObject(value)) return bad("must be an object");
      for (const k of schema.required ?? []) {
        if (!(k in value)) return bad("is required", `${at}/${k}`);
      }
      const count = Object.keys(value).length;
      if (count < schema.minProperties)
        return bad("must name at least one field");
      if (count > schema.maxProperties)
        return bad(`must have at most ${schema.maxProperties} entries`);
      const names = schema.propertyNames?.pattern;
      for (const [k, v] of Object.entries(value)) {
        const field = `${at}/${k}`;
        if (names && !new RegExp(names).test(k))
          return bad(hints[names] ?? "is not an allowed name", field);
        const sub = schema.properties?.[k] ?? schema.additionalProperties;
        if (sub === false) return bad("is not allowed", field);
        const e = isObject(sub) && schemaError(sub, v, field, hints);
        if (e) return e;
      }
      return null;
    }
    case "array":
      if (!Array.isArray(value)) return bad("must be a list");
      if (value.length > schema.maxItems)
        return bad(`must have at most ${schema.maxItems} items`);
      if (schema.uniqueItems && new Set(value).size !== value.length)
        return bad("must not repeat an item");
      for (const [i, v] of schema.items ? value.entries() : []) {
        const e = schemaError(schema.items, v, `${at}/${i}`, hints);
        if (e) return e;
      }
      return null;
    case "string":
      if (typeof value !== "string") return bad("must be a string");
      if (value.length < schema.minLength)
        return bad(
          schema.minLength === 1 ? "must not be empty" : "is too short",
        );
      if (value.length > schema.maxLength)
        return bad(schema.maxLength === 0 ? "must be empty" : "is too long");
      if (schema.pattern && !new RegExp(schema.pattern).test(value))
        return bad(hints[schema.pattern] ?? "has the wrong form");
      return null;
    case "integer":
      if (!Number.isInteger(value) || Number(value) < schema.minimum)
        return bad(
          schema.minimum === undefined
            ? "must be a whole number"
            : `must be a whole number of at least ${schema.minimum}`,
        );
      return null;
    case "boolean":
      return typeof value === "boolean" ? null : bad("must be true or false");
    default:
      return null;
  }
}
