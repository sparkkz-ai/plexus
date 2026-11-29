import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPackage } from "../src/index.js";

export const FIXTURES = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
);

/** Short timeouts so the kit's own tests stay fast; the spec values are the defaults. */
export const FAST = Object.freeze({
  describe: 3000,
  init: 3000,
  call: 3000,
  ping: 500,
  shutdown: 2000,
  exit: 1500,
  settle: 50,
  kill: 500,
});

export const P_IDS = Array.from({ length: 11 }, (_, i) => `P${i + 1}`);
export const A_IDS = ["A1", "A2", "A3", "A4", "A5"];

/** @param {...string} parts */
export function fixture(...parts) {
  return path.join(FIXTURES, ...parts);
}

/** @type {Map<string, Promise<any>>} */
const cache = new Map();

/**
 * Runs the kit on a fixture package once per test file.
 * @param {string} rel
 */
export function runFixture(rel) {
  let run = cache.get(rel);
  if (!run) {
    run = runPackage(fixture(rel), { timeouts: FAST });
    cache.set(rel, run);
  }
  return run;
}

/**
 * The ids whose status is `fail`, with their details.
 * @param {Record<string, {status: string, detail?: string}>} results
 */
export function failures(results) {
  return Object.entries(results)
    .filter(([, r]) => r.status === "fail")
    .map(([id, r]) => `${id}: ${r.detail ?? ""}`);
}
