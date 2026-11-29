import { randomBytes as nodeRandomBytes } from "node:crypto";

const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MAX_RANDOM_80_BIT = 0xffffffffffffffffffffn; // 2^80 - 1

/**
 * Encodes a numeric value into a fixed-length Crockford Base32 string.
 *
 * @param {bigint | number} num
 * @param {number} length
 * @returns {string}
 */
function encodeBase32(num, length) {
  let val = BigInt(num);
  const chars = new Array(length);
  for (let i = length - 1; i >= 0; i--) {
    chars[i] = CROCKFORD_BASE32[Number(val % 32n)];
    val /= 32n;
  }
  return chars.join("");
}

/**
 * Converts a 10-byte Uint8Array / Buffer to an 80-bit BigInt.
 *
 * @param {Uint8Array} bytes
 * @returns {bigint}
 */
function bytesToBigInt80(bytes) {
  let val = 0n;
  for (let i = 0; i < 10; i++) {
    val = (val << 8n) | BigInt(bytes[i]);
  }
  return val;
}

/**
 * @typedef {Object} UlidGeneratorOptions
 * @property {{ nowMs: () => number } | (() => number)} [clock] Injected clock source.
 * @property {(count: number) => Uint8Array} [randomBytes] Injected entropy function.
 */

/**
 * @typedef {Object} UlidGenerator
 * @property {() => string} next Generates and returns the next monotonic 26-character ULID.
 */

/**
 * Creates a monotonic ULID generator.
 * Monotonic within the same millisecond: increments the 80-bit random component by 1,
 * and throws on 80-bit overflow. Handles non-advancing / backward clock safely.
 *
 * @param {UlidGeneratorOptions} [options={}]
 * @returns {UlidGenerator}
 */
export function createUlidGenerator(options = {}) {
  const clock = options.clock;
  const getRandomBytes =
    options.randomBytes ?? ((count) => nodeRandomBytes(count));

  let lastTimeMs = -1;
  let lastRandVal = 0n;

  function getTimeMs() {
    if (clock) {
      if (typeof clock === "function") {
        return clock();
      }
      if (typeof clock === "object" && typeof clock.nowMs === "function") {
        return clock.nowMs();
      }
    }
    return Date.now();
  }

  return {
    next() {
      const nowMs = getTimeMs();

      if (nowMs > lastTimeMs) {
        lastTimeMs = nowMs;
        const bytes = getRandomBytes(10);
        lastRandVal = bytesToBigInt80(bytes);
      } else {
        // Monotonic increment within the same millisecond or backward clock
        lastRandVal += 1n;
        if (lastRandVal > MAX_RANDOM_80_BIT) {
          throw new Error(
            "ULID monotonicity overflow: 80-bit random component exceeded",
          );
        }
      }

      const timePart = encodeBase32(lastTimeMs, 10);
      const randPart = encodeBase32(lastRandVal, 16);
      return `${timePart}${randPart}`;
    },
  };
}

const defaultGenerator = createUlidGenerator();

/**
 * Generates a ULID using the default generator.
 *
 * @returns {string}
 */
export function ulid() {
  return defaultGenerator.next();
}

/**
 * Validates a 26-character Crockford Base32 upper-case ULID.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isValidUlid(id) {
  if (typeof id !== "string") return false;
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id);
}

/**
 * Returns the short form of a ULID (last 8 characters).
 *
 * @param {string} ulidString
 * @returns {string}
 */
export function shortUlid(ulidString) {
  return ulidString.slice(-8);
}

/**
 * Validates an 8-character Crockford Base32 short id (case-insensitive).
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isValidShortId(id) {
  if (typeof id !== "string") return false;
  return /^[0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{8}$/.test(id);
}

/**
 * Error thrown when a short id matches more than one candidate.
 */
export class AmbiguousIdError extends Error {
  /**
   * @param {string[]} matches
   */
  constructor(matches) {
    super(
      `Ambiguous short id matches multiple candidates: ${matches.join(", ")}`,
    );
    this.name = "AmbiguousIdError";
    this.code = "invalid";
    this.details = { matches };
  }
}

/**
 * Resolves a full ULID or case-insensitive 8-character short id against candidate ids.
 * Returns the matched full ULID when unique, null when 0 match,
 * and throws AmbiguousIdError with { code: "invalid", details: { matches } } when >1 match.
 *
 * @param {string} input
 * @param {Iterable<string>} candidates
 * @returns {string | null}
 */
export function resolveShortId(input, candidates) {
  if (typeof input !== "string") return null;
  const inputUpper = input.toUpperCase();

  /** @type {Set<string>} */
  const matches = new Set();

  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const candidateUpper = candidate.toUpperCase();

    if (candidateUpper === inputUpper) {
      matches.add(candidate);
    } else if (inputUpper.length === 8 && candidateUpper.endsWith(inputUpper)) {
      matches.add(candidate);
    }
  }

  if (matches.size === 0) {
    return null;
  }
  if (matches.size === 1) {
    return matches.values().next().value ?? null;
  }

  const sortedMatches = Array.from(matches).sort();
  throw new AmbiguousIdError(sortedMatches);
}

/**
 * Validates a job id slug: ^[a-z0-9]+(-[a-z0-9]+)*$, 1-64 characters.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isValidJobId(id) {
  if (typeof id !== "string") return false;
  if (id.length < 1 || id.length > 64) return false;
  return /^[a-z0-9]+(-[a-z0-9]+)*$/.test(id);
}

/**
 * Derives a job id from title, cutting at hyphen boundary <= 40 chars and resolving collisions.
 *
 * @param {string} title
 * @param {Iterable<string>} [existingIds=new Set()]
 * @returns {string}
 */
export function deriveJobId(title, existingIds = new Set()) {
  if (typeof title !== "string") {
    return "job";
  }

  let slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  if (!slug) {
    slug = "job";
  }

  if (slug.length > 40) {
    if (slug[40] === "-") {
      slug = slug.slice(0, 40);
    } else {
      let cut = slug.slice(0, 40);
      const lastDash = cut.lastIndexOf("-");
      if (lastDash > 0) {
        cut = cut.slice(0, lastDash);
      }
      cut = cut.replace(/-+$/g, "");
      slug = cut || slug.slice(0, 40);
    }
  }

  const existing =
    existingIds instanceof Set ? existingIds : new Set(existingIds);

  if (!existing.has(slug)) {
    return slug;
  }

  let counter = 2;
  while (true) {
    const suffix = `-${counter}`;
    let base = slug;
    if (base.length + suffix.length > 64) {
      base = base.slice(0, 64 - suffix.length).replace(/-+$/g, "");
    }
    const candidate = `${base}${suffix}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
    counter++;
  }
}

/**
 * Validates a run id: <n> or <series>-<n>.
 * n is a positive integer without leading zeros.
 * series is a slug that ends with a letter, <= 32 chars.
 * Total length <= 48 chars.
 *
 * @param {unknown} id
 * @returns {boolean}
 */
export function isValidRunId(id) {
  if (typeof id !== "string") return false;
  if (id.length < 1 || id.length > 48) return false;
  const lastDash = id.lastIndexOf("-");
  if (lastDash > 32) return false;
  return /^([a-z]([a-z0-9]*(-[a-z0-9]+)*[a-z])?-)?[1-9][0-9]{0,5}$/.test(id);
}

/**
 * Computes next run id for a job, incrementing n for un-prefixed runs or the specified series.
 *
 * @param {Iterable<string>} existingRunIds
 * @param {string | null} [series=null]
 * @returns {string}
 */
export function nextRunId(existingRunIds, series = null) {
  let highestN = 0;

  if (series != null && series !== "") {
    if (
      typeof series !== "string" ||
      series.length > 32 ||
      !/^[a-z]([a-z0-9]*(-[a-z0-9]+)*[a-z])?$/.test(series)
    ) {
      throw new Error(`Invalid series slug: "${series}"`);
    }

    const prefix = `${series}-`;
    for (const runId of existingRunIds) {
      if (typeof runId === "string" && runId.startsWith(prefix)) {
        const numPart = runId.slice(prefix.length);
        if (/^[1-9][0-9]*$/.test(numPart)) {
          const n = Number.parseInt(numPart, 10);
          if (n > highestN) {
            highestN = n;
          }
        }
      }
    }
    return `${series}-${highestN + 1}`;
  }

  for (const runId of existingRunIds) {
    if (typeof runId === "string" && /^[1-9][0-9]*$/.test(runId)) {
      const n = Number.parseInt(runId, 10);
      if (n > highestN) {
        highestN = n;
      }
    }
  }
  return String(highestN + 1);
}

/**
 * @typedef {Object} RefKeyParts
 * @property {string} system
 * @property {string} kind
 * @property {string} id
 */

/**
 * Formats a ref object as a ref key: <system>:<kind>:<id>.
 *
 * @param {{ system: string, kind: string, id: string }} ref
 * @returns {string}
 */
export function formatRefKey(ref) {
  return `${ref.system}:${ref.kind}:${ref.id}`;
}

/**
 * Parses a ref key (<system>:<kind>:<id>), splitting at the first two colons only.
 *
 * @param {string} key
 * @returns {RefKeyParts}
 */
export function parseRefKey(key) {
  if (typeof key !== "string") {
    throw new TypeError("Ref key must be a string");
  }
  const firstColon = key.indexOf(":");
  if (firstColon === -1) {
    throw new Error(`Invalid ref key (missing colons): "${key}"`);
  }
  const secondColon = key.indexOf(":", firstColon + 1);
  if (secondColon === -1) {
    throw new Error(`Invalid ref key (missing second colon): "${key}"`);
  }

  const system = key.slice(0, firstColon);
  const kind = key.slice(firstColon + 1, secondColon);
  const id = key.slice(secondColon + 1);

  return { system, kind, id };
}
