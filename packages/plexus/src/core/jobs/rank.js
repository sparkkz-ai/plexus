// Placing a job in the one rank order of all live jobs (data README 5.3).

import { between, MAX_RANK_LENGTH, rebalance } from "../rank/index.js";

/**
 * @typedef {{ id: string, rank: string }} Ranked
 *
 * @typedef {object} Placement
 * @property {string} rank The job's new rank.
 * @property {Map<string, string> | null} rebalanced New ranks of the other
 *   live jobs when the order had to be rebalanced; null otherwise.
 */

/**
 * Board order: rank byte by byte, ties by id.
 * @param {Ranked} a
 * @param {Ranked} b
 */
export function byRank(a, b) {
  if (a.rank !== b.rank) return a.rank < b.rank ? -1 : 1;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/**
 * A rank for a job inserted at `index` of `others` (the other live jobs in
 * rank order): `between` its neighbours, or a rebalance of every live job
 * when that is impossible (equal neighbours) or longer than 64 characters.
 * @param {Ranked[]} others In rank order, without the job placed.
 * @param {number} index
 * @param {string} id The job placed.
 * @returns {Placement}
 */
export function placeAt(others, index, id) {
  const lower = index > 0 ? others[index - 1].rank : null;
  const upper = index < others.length ? others[index].rank : null;
  try {
    const rank = between(lower, upper);
    if (rank.length <= MAX_RANK_LENGTH) return { rank, rebalanced: null };
  } catch {
    // Equal or out-of-order neighbours: rebalance below.
  }
  const order = [...others.slice(0, index), { id }, ...others.slice(index)];
  const keys = rebalance(order.length);
  /** @type {Map<string, string>} */
  const rebalanced = new Map();
  let rank = "";
  order.forEach((job, i) => {
    if (job.id === id) rank = keys[i];
    else rebalanced.set(job.id, keys[i]);
  });
  return { rank, rebalanced };
}
