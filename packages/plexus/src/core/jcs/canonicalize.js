/**
 * Checks for lone surrogate code units in a string.
 * RFC 8785 requires well-formed UTF-8; lone surrogates are rejected.
 *
 * @param {string} str
 */
function assertNoLoneSurrogates(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i++; // Valid surrogate pair
          continue;
        }
      }
      throw new TypeError(
        `Lone surrogate U+${code.toString(16).toUpperCase()} is not allowed in canonical JSON`,
      );
    }
    if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError(
        `Lone surrogate U+${code.toString(16).toUpperCase()} is not allowed in canonical JSON`,
      );
    }
  }
}

/**
 * RFC 8785 JSON Canonicalization Scheme (JCS).
 * Browser-safe: pure ES2023 with zero Node built-in imports.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function canonicalize(value) {
  if (
    value === undefined ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    return undefined;
  }

  if (value === null) {
    return "null";
  }

  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(`Cannot canonicalize non-finite number: ${value}`);
    }
    if (Object.is(value, -0)) {
      return "0";
    }
    return JSON.stringify(value);
  }

  if (typeof value === "string") {
    assertNoLoneSurrogates(value);
    return JSON.stringify(value);
  }

  if (typeof value === "bigint") {
    throw new TypeError("Cannot canonicalize BigInt");
  }

  if (Array.isArray(value)) {
    const elements = value.map((item) => {
      const res = canonicalize(item);
      return res === undefined ? "null" : res;
    });
    return `[${elements.join(",")}]`;
  }

  if (typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const obj =
      typeof (/** @type {{ toJSON?: () => unknown }} */ (value).toJSON) ===
      "function"
        ? /** @type {Record<string, unknown>} */ (
            /** @type {{ toJSON: () => unknown }} */ (value).toJSON()
          )
        : /** @type {Record<string, unknown>} */ (value);

    if (obj === null || typeof obj !== "object") {
      return canonicalize(obj);
    }

    if (Array.isArray(obj)) {
      return canonicalize(obj);
    }

    const keys = Object.keys(obj);
    // Sort keys by UTF-16 code units per RFC 8785 §3.2.3
    keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const parts = [];
    for (const key of keys) {
      assertNoLoneSurrogates(key);
      const val = obj[key];
      const serialized = canonicalize(val);
      if (serialized !== undefined) {
        parts.push(`${JSON.stringify(key)}:${serialized}`);
      }
    }
    return `{${parts.join(",")}}`;
  }

  throw new TypeError(`Unsupported type for canonicalization: ${typeof value}`);
}

/**
 * Canonicalizes an action content payload ({ integration, action, target, content }).
 * Ignores any extra properties on payload.
 * Browser-safe: pure ES2023 with zero Node built-in imports.
 *
 * @param {unknown} payload
 * @returns {string}
 */
export function canonicalizeActionContent(payload) {
  if (
    payload === null ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    throw new TypeError("Action content payload must be a non-null object");
  }

  const { integration, action, target, content } =
    /** @type {Record<string, unknown>} */ (payload);

  if (typeof integration !== "string") {
    throw new TypeError("Action integration must be a string");
  }
  if (typeof action !== "string") {
    throw new TypeError("Action name must be a string");
  }
  if (target === null || typeof target !== "object" || Array.isArray(target)) {
    throw new TypeError("Action target must be a non-null object");
  }
  if (content === undefined || canonicalize(content) === undefined) {
    throw new TypeError("Action content must be a valid JSON value");
  }

  return /** @type {string} */ (
    canonicalize({ integration, action, target, content })
  );
}
