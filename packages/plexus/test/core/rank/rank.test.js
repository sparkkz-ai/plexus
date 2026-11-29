import assert from "node:assert/strict";
import test from "node:test";
import {
  between,
  isValidRank,
  MAX_RANK_LENGTH,
  needsRebalance,
  rebalance,
} from "../../../src/core/rank/index.js";

test("data:RANK-01 isValidRank validates rank strings", () => {
  assert.equal(isValidRank("V"), true);
  assert.equal(isValidRank("k"), true);
  assert.equal(isValidRank("F"), true);
  assert.equal(isValidRank("VV"), true);
  assert.equal(isValidRank("a0VV"), true);
  assert.equal(isValidRank("1"), true);
  assert.equal(isValidRank("Z"), true);
  assert.equal(isValidRank("z"), true);

  // Rejections:
  assert.equal(isValidRank(""), false); // empty
  assert.equal(isValidRank("0"), false); // ends in 0
  assert.equal(isValidRank("V0"), false); // ends in 0
  assert.equal(isValidRank("a0"), false); // ends in 0
  assert.equal(isValidRank("a-b"), false); // invalid char -
  assert.equal(isValidRank("a_b"), false); // invalid char _
  assert.equal(isValidRank("a b"), false); // space
  assert.equal(isValidRank("V".repeat(65)), false); // exceeds 64 chars
  assert.equal(isValidRank(null), false);
  assert.equal(isValidRank(123), false);
});

test("data:RANK-02 between matches table cases in spec/data/README.md 5.3", () => {
  assert.equal(between(null, null), "V");
  assert.equal(between("V", null), "k");
  assert.equal(between(null, "V"), "F");
  assert.equal(between("V", "W"), "VV");
  assert.equal(between("a0V", "a0W"), "a0VV");
});

test("data:RANK-03 between validates inputs", () => {
  assert.throws(
    () => between("V0", null),
    (err) => err instanceof Error && /invalid/i.test(err.message),
  );
  assert.throws(
    () => between(null, "W0"),
    (err) => err instanceof Error && /invalid/i.test(err.message),
  );
  assert.throws(
    () => between("W", "V"),
    (err) => err instanceof Error && /invalid|order|greater/i.test(err.message),
  );
  assert.throws(
    () => between("V", "V"),
    (err) => err instanceof Error && /invalid|order|equal/i.test(err.message),
  );
});

test("data:RANK-04 rebalance matches check-data.mjs cases", () => {
  for (const n of [1, 2, 61, 62, 500, 3843]) {
    const r = rebalance(n);
    assert.equal(r.length, n);

    // Strictly ascending order
    for (let i = 1; i < r.length; i++) {
      assert.ok(
        r[i - 1] < r[i],
        `Expected ${r[i - 1]} < ${r[i]} at index ${i} for n=${n}`,
      );
    }

    // Every key is non-empty, <= 3 chars for n <= 3843, and never ends in '0'
    for (const k of r) {
      assert.ok(
        k.length > 0 && k.length <= 3,
        `Expected key ${k} length 1..3 for n=${n}`,
      );
      assert.ok(!k.endsWith("0"), `Key ${k} ends in 0 for n=${n}`);
      assert.equal(isValidRank(k), true);
    }
  }
});

test("data:RANK-05 rebalance generates strictly ordered, valid rank strings for arbitrary counts", () => {
  const r = rebalance(10);
  assert.equal(r.length, 10);
  for (let i = 1; i < r.length; i++) {
    assert.ok(r[i - 1] < r[i]);
  }
  for (const k of r) {
    assert.equal(isValidRank(k), true);
  }
});

test("data:RANK-06 needsRebalance detects ranks reaching max length (64 chars)", () => {
  assert.equal(MAX_RANK_LENGTH, 64);
  assert.equal(needsRebalance("V".repeat(63)), false);
  assert.equal(needsRebalance("V".repeat(64)), false);
  assert.equal(needsRebalance("V".repeat(65)), true);
});
