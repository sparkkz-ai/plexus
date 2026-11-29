const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DEFAULT_INITIAL_TIMESTAMP = 1767225600000; // 2026-01-01T00:00:00.000Z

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
 * @typedef {Object} IdGeneratorOptions
 * @property {{ nowMs?: () => number } | (() => number) | number} [clock] Optional clock or timestamp source.
 * @property {number} [seed=1] Initial counter value.
 */

/**
 * @typedef {Object} IdGenerator
 * @property {() => string} next Generates and returns the next 26-character ULID string.
 * @property {() => string} peek Returns the next ULID string without advancing state.
 * @property {(seed?: number) => void} reset Resets generator counter to initial or specified seed.
 */

/**
 * Creates a deterministic, monotonically increasing 26-character Crockford Base32 ULID generator.
 * Zero crypto.randomBytes / Math.random().
 *
 * @param {IdGeneratorOptions} [options={}]
 * @returns {IdGenerator}
 */
export function createIdGenerator(options = {}) {
  const initialSeed = options.seed ?? 1;
  let counter = BigInt(initialSeed);
  let lastTimeMs = 0;

  function getTimeMs() {
    if (options.clock) {
      if (
        typeof options.clock === "object" &&
        typeof options.clock.nowMs === "function"
      ) {
        return options.clock.nowMs();
      }
      if (typeof options.clock === "function") {
        return options.clock();
      }
      if (typeof options.clock === "number") {
        return options.clock;
      }
    }
    return DEFAULT_INITIAL_TIMESTAMP;
  }

  function computeId(currentCounter) {
    let timeMs = getTimeMs();
    if (timeMs < lastTimeMs) {
      timeMs = lastTimeMs;
    }
    const timePart = encodeBase32(timeMs, 10);
    const randPart = encodeBase32(currentCounter, 16);
    return `${timePart}${randPart}`;
  }

  return {
    next() {
      const timeMs = getTimeMs();
      if (timeMs > lastTimeMs) {
        lastTimeMs = timeMs;
      }
      const id = computeId(counter);
      counter += 1n;
      return id;
    },
    peek() {
      return computeId(counter);
    },
    reset(seed = initialSeed) {
      counter = BigInt(seed);
      lastTimeMs = 0;
    },
  };
}
