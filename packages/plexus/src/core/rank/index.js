export const MAX_RANK_LENGTH = 64;

const D = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

/**
 * Validates a rank string: non-empty string over 0-9A-Za-z, <= 64 chars, never ending in '0'.
 *
 * @param {unknown} rank
 * @returns {boolean}
 */
export function isValidRank(rank) {
  if (typeof rank !== "string") return false;
  if (rank.length < 1 || rank.length > MAX_RANK_LENGTH) return false;
  return /^[0-9A-Za-z]*[1-9A-Za-z]$/.test(rank);
}

/**
 * Checks whether a rank key needs rebalancing (reached or exceeded MAX_RANK_LENGTH).
 *
 * @param {string} rank
 * @returns {boolean}
 */
export function needsRebalance(rank) {
  if (typeof rank !== "string") return false;
  return rank.length >= MAX_RANK_LENGTH;
}

/**
 * Returns a key strictly between a and b in 0-9A-Za-z ASCII ordering.
 * a null means the start, b null the end.
 *
 * @param {string | null} a
 * @param {string | null} b
 * @returns {string}
 */
export function between(a, b) {
  if (a !== null && !isValidRank(a)) {
    throw new Error(`Invalid lower rank 'a': "${a}"`);
  }
  if (b !== null && !isValidRank(b)) {
    throw new Error(`Invalid upper rank 'b': "${b}"`);
  }
  if (a !== null && b !== null && a >= b) {
    throw new Error(
      `Invalid rank order: lower rank 'a' ("${a}") must be strictly less than upper rank 'b' ("${b}")`,
    );
  }

  let out = "";
  for (let i = 0; ; i++) {
    const da = a && i < a.length ? D.indexOf(a[i]) : 0;
    const db = b != null && i < b.length ? D.indexOf(b[i]) : 62;
    if (da === db) {
      out += D[da];
      continue;
    }
    if (db - da > 1) {
      return out + D[Math.floor((da + db) / 2)];
    }
    out += D[da];
    b = null;
  }
}

/**
 * Rebalances rank keys for n items.
 * Generates L-digit base-62 keys with trailing '0' digits removed.
 *
 * @param {number} n
 * @returns {string[]}
 */
export function rebalance(n) {
  if (n <= 0) return [];
  const L = 1 + Math.ceil(Math.log(n + 1) / Math.log(62));
  const big = 62n ** BigInt(L);
  return Array.from({ length: n }, (_, i) => {
    let v = (BigInt(i + 1) * big) / BigInt(n + 1);
    let s = "";
    for (let k = 0; k < L; k++) {
      s = D[Number(v % 62n)] + s;
      v /= 62n;
    }
    return s.replace(/0+$/, "");
  });
}
