import assert from "node:assert/strict";
import test from "node:test";
import {
  AmbiguousIdError,
  createUlidGenerator,
  deriveJobId,
  formatRefKey,
  isValidJobId,
  isValidRunId,
  isValidShortId,
  isValidUlid,
  nextRunId,
  parseRefKey,
  resolveShortId,
  shortUlid,
} from "../../../src/core/ids/index.js";
import { createClock } from "../../helpers/index.js";

/**
 * Creates a deterministic randomBytes function returning fixed byte patterns.
 *
 * @param {number[]} byteValues
 * @returns {(count: number) => Uint8Array}
 */
function createDeterministicRandomBytes(byteValues) {
  let callIndex = 0;
  return (count) => {
    const bytes = new Uint8Array(count);
    for (let i = 0; i < count; i++) {
      bytes[i] = byteValues[(callIndex + i) % byteValues.length];
    }
    callIndex += count;
    return bytes;
  };
}

test("data:ID-01 createUlidGenerator produces valid 26-char Crockford Base32 ULID matching schema", () => {
  const clock = createClock("2026-01-01T00:00:00.000Z");
  const randomBytes = createDeterministicRandomBytes([
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
  ]);
  const gen = createUlidGenerator({ clock, randomBytes });

  const id = gen.next();
  assert.equal(typeof id, "string");
  assert.equal(id.length, 26);
  assert.match(id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
  assert.equal(isValidUlid(id), true);
});

test("data:ID-02 createUlidGenerator is strictly monotonic within the same millisecond", () => {
  const clock = createClock("2026-01-01T12:00:00.000Z");
  const randomBytes = createDeterministicRandomBytes([
    0, 0, 0, 0, 0, 0, 0, 0, 0, 1,
  ]);
  const gen = createUlidGenerator({ clock, randomBytes });

  const id1 = gen.next();
  const id2 = gen.next();
  const id3 = gen.next();

  assert.equal(id1.length, 26);
  assert.equal(id2.length, 26);
  assert.equal(id3.length, 26);

  // Time prefix (first 10 chars) must be identical
  assert.equal(id1.slice(0, 10), id2.slice(0, 10));
  assert.equal(id2.slice(0, 10), id3.slice(0, 10));

  // Monotonically increasing
  assert.ok(id1 < id2, `Expected ${id1} < ${id2}`);
  assert.ok(id2 < id3, `Expected ${id2} < ${id3}`);
});

test("data:ID-03 createUlidGenerator throws on 80-bit random component overflow", () => {
  const clock = createClock("2026-01-01T12:00:00.000Z");
  // Fill all 10 bytes with 0xFF (maximum 80-bit number)
  const allOnes = new Array(10).fill(0xff);
  const randomBytes = () => new Uint8Array(allOnes);
  const gen = createUlidGenerator({ clock, randomBytes });

  const id1 = gen.next();
  assert.equal(id1.slice(10), "ZZZZZZZZZZZZZZZZ");

  // Next call in the same millisecond must overflow 80-bit space and throw
  assert.throws(
    () => gen.next(),
    (err) => err instanceof Error && /overflow/i.test(err.message),
  );
});

test("data:ID-04 createUlidGenerator handles clock moving backwards safely", () => {
  const clock = createClock("2026-01-01T12:00:01.000Z");
  const randomBytes = createDeterministicRandomBytes([
    10, 20, 30, 40, 50, 60, 70, 80, 90, 100,
  ]);
  const gen = createUlidGenerator({ clock, randomBytes });

  const id1 = gen.next();

  // Move clock backwards by 500ms
  clock.set("2026-01-01T12:00:00.500Z");
  const id2 = gen.next();

  assert.ok(
    id1 < id2,
    `Expected ${id1} < ${id2} even after backward clock adjustment`,
  );
});

test("data:ID-05 createUlidGenerator uses injected clock and deterministic randomBytes", () => {
  const clock = createClock("2026-01-01T00:00:00.000Z"); // 1767225600000 ms -> 01KDVDNA00...
  const randomBytes = () => new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const gen = createUlidGenerator({ clock, randomBytes });

  const id = gen.next();
  assert.equal(id, "01KDVDNA000000000000000000");
});

test("data:ID-06 isValidUlid validates full 26-character ULIDs", () => {
  assert.equal(isValidUlid("01JH2E00000000000000000000"), true);
  assert.equal(isValidUlid("7ZZZZZZZZZZZZZZZZZZZZZZZZZ"), true);

  // Rejections
  assert.equal(isValidUlid(""), false);
  assert.equal(isValidUlid("01JH2E0000"), false); // too short
  assert.equal(isValidUlid("01JH2E000000000000000000000"), false); // too long (27)
  assert.equal(isValidUlid("01jh2e00000000000000000000"), false); // lowercase
  assert.equal(isValidUlid("01JH2E0000000000000000000I"), false); // 'I' excluded
  assert.equal(isValidUlid("01JH2E0000000000000000000L"), false); // 'L' excluded
  assert.equal(isValidUlid("01JH2E0000000000000000000O"), false); // 'O' excluded
  assert.equal(isValidUlid("01JH2E0000000000000000000U"), false); // 'U' excluded
  assert.equal(isValidUlid(null), false);
  assert.equal(isValidUlid(123), false);
});

test("data:ID-07 shortUlid extracts last 8 characters", () => {
  const full = "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D";
  assert.equal(shortUlid(full), "3W1Z6Y0D");
});

test("data:ID-08 isValidShortId validates 8-character Crockford Base32", () => {
  assert.equal(isValidShortId("3W1Z6Y0D"), true);
  assert.equal(isValidShortId("3w1z6y0d"), true); // case-insensitive check
  assert.equal(isValidShortId("00000000"), true);

  assert.equal(isValidShortId("3W1Z6Y0"), false); // 7 chars
  assert.equal(isValidShortId("3W1Z6Y0DD"), false); // 9 chars
  assert.equal(isValidShortId("3W1Z6Y0I"), false); // excluded 'I'
  assert.equal(isValidShortId("3W1Z6Y0L"), false); // excluded 'L'
  assert.equal(isValidShortId(""), false);
  assert.equal(isValidShortId(null), false);
});

test("data:ID-09 resolveShortId resolves unique short id case-insensitively", () => {
  const candidate1 = "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D";
  const candidate2 = "01JQ9C4RXT2M8B5K7Q8A7B6C5E";
  const candidates = [candidate1, candidate2];

  // Match via uppercase short id
  assert.equal(resolveShortId("3W1Z6Y0D", candidates), candidate1);

  // Match via lowercase short id
  assert.equal(resolveShortId("3w1z6y0d", candidates), candidate1);

  // Match via full ULID
  assert.equal(resolveShortId(candidate2, candidates), candidate2);
  assert.equal(
    resolveShortId(candidate2.toLowerCase(), candidates),
    candidate2,
  );

  // Duplicate candidate entries resolve cleanly
  assert.equal(
    resolveShortId("3W1Z6Y0D", [candidate1, candidate1]),
    candidate1,
  );
  assert.equal(
    resolveShortId(candidate1, [candidate1, candidate1]),
    candidate1,
  );
});

test("data:ID-10 resolveShortId returns null when no candidate matches", () => {
  const candidates = ["01JQ9C4RXT2M8B5K7Q3W1Z6Y0D"];
  assert.equal(resolveShortId("8A7B6C5E", candidates), null);
  assert.equal(resolveShortId("NONEXIST", candidates), null);
});

test("data:ID-11 resolveShortId fails with invalid and details.matches when multiple candidates match (api:V9)", () => {
  const candidate1 = "01AAAAAAAAAAAAAAA3W1Z6Y0D";
  const candidate2 = "01BBBBBBBBBBBBBBB3W1Z6Y0D";
  const candidates = [candidate2, candidate1]; // unsorted

  assert.throws(
    () => resolveShortId("3W1Z6Y0D", candidates),
    (/** @type {any} */ err) => {
      assert.ok(err instanceof AmbiguousIdError);
      assert.equal(err.code, "invalid");
      assert.deepEqual(err.details, {
        matches: [candidate1, candidate2], // sorted
      });
      return true;
    },
  );
});

test("data:ID-12 isValidJobId validates job id slug format (1-64 chars)", () => {
  assert.equal(isValidJobId("job-1"), true);
  assert.equal(isValidJobId("my-feature-task"), true);
  assert.equal(isValidJobId("a"), true);
  assert.equal(isValidJobId("123"), true);
  assert.equal(isValidJobId("a".repeat(64)), true);

  assert.equal(isValidJobId(""), false);
  assert.equal(isValidJobId("-start"), false);
  assert.equal(isValidJobId("end-"), false);
  assert.equal(isValidJobId("UPPER"), false);
  assert.equal(isValidJobId("two--hyphens"), false);
  assert.equal(isValidJobId("has space"), false);
  assert.equal(isValidJobId("a".repeat(65)), false);
  assert.equal(isValidJobId(null), false);
});

test("data:ID-13 deriveJobId creates slug from title, cutting at hyphen boundary <= 40 chars", () => {
  assert.equal(
    deriveJobId("Add User Authentication Feature"),
    "add-user-authentication-feature",
  );
  assert.equal(
    deriveJobId(
      "A very long title that has many words and exceeds forty characters comfortably",
    ),
    "a-very-long-title-that-has-many-words",
  );
  // Word with no hyphens cutting at 40
  const longWord = "supercalifragilisticexpialidociousincomprehensibility";
  assert.equal(deriveJobId(longWord), longWord.slice(0, 40));

  // Non-alphanumeric cleanup
  assert.equal(
    deriveJobId("Fix issue #412: CI/CD & deploy!"),
    "fix-issue-412-ci-cd-deploy",
  );

  // Boundary hyphen at exact index 40
  assert.equal(
    deriveJobId("tenchars01-tenchars02-tenchars03-1234567-extra"),
    "tenchars01-tenchars02-tenchars03-1234567",
  );

  // Fallback for empty title
  assert.equal(deriveJobId("***"), "job");
});

test("data:ID-14 deriveJobId handles collision with existing IDs (-2, -3, ...)", () => {
  const existing = new Set(["build-auth", "build-auth-2"]);
  assert.equal(deriveJobId("Build Auth", existing), "build-auth-3");
});

test("data:ID-15 isValidRunId validates <n> and <series>-<n> formats", () => {
  assert.equal(isValidRunId("1"), true);
  assert.equal(isValidRunId("42"), true);
  assert.equal(isValidRunId("worker-1"), true);
  assert.equal(isValidRunId("worker-fix-3"), true);
  assert.equal(isValidRunId(`${"a".repeat(32)}-1`), true);

  // Invalid cases
  assert.equal(isValidRunId("0"), false); // must be >= 1
  assert.equal(isValidRunId("01"), false); // no leading zeros
  assert.equal(isValidRunId("-1"), false);
  assert.equal(isValidRunId("worker_1"), false);
  assert.equal(isValidRunId("worker--1"), false);
  assert.equal(isValidRunId("worker1-1"), false); // series must end in a letter
  assert.equal(isValidRunId("fix-2-3"), false); // series ending in digit is invalid per schema
  assert.equal(isValidRunId(`${"a".repeat(33)}-1`), false); // series exceeds 32 chars
  assert.equal(isValidRunId(""), false);
  assert.equal(isValidRunId(null), false);
});

test("data:ID-16 nextRunId increments run number for un-prefixed runs", () => {
  assert.equal(nextRunId([]), "1");
  assert.equal(nextRunId(["1", "2", "3"]), "4");
  assert.equal(nextRunId(["1", "5", "worker-10"]), "6");
});

test("data:ID-17 nextRunId increments run number for specified series", () => {
  assert.equal(nextRunId([], "worker"), "worker-1");
  assert.equal(
    nextRunId(["1", "worker-1", "worker-2", "fix-5"], "worker"),
    "worker-3",
  );
  assert.equal(nextRunId(["1"], "worker"), "worker-1");
});

test("data:ID-18 formatRefKey and parseRefKey handle ref with colons in id", () => {
  const ref = {
    system: "github",
    kind: "pr",
    id: "owner/repo#42",
    role: "primary",
  };
  const key = formatRefKey(ref);
  assert.equal(key, "github:pr:owner/repo#42");

  const parsed = parseRefKey(key);
  assert.deepEqual(parsed, {
    system: "github",
    kind: "pr",
    id: "owner/repo#42",
  });

  // Id with multiple colons
  const dockerKey = "docker:image:registry.example.com:5000/app:latest";
  const parsedDocker = parseRefKey(dockerKey);
  assert.deepEqual(parsedDocker, {
    system: "docker",
    kind: "image",
    id: "registry.example.com:5000/app:latest",
  });
});
