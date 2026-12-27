import assert from "node:assert/strict";
import test from "node:test";
import {
  fail,
  firstLine,
  invalid,
  mapBounded,
  retryAfterSeconds,
  schemaError,
} from "../src/index.js";

test("sdk:helpers failure answers hold a field only when given one", () => {
  assert.deepEqual(fail("internal", "broken"), {
    ok: false,
    code: "internal",
    reason: "broken",
  });
  assert.deepEqual(invalid("is empty", "/a"), {
    ok: false,
    code: "invalid",
    reason: "is empty",
    field: "/a",
  });
  assert.equal(firstLine("\n  \r\n  one \n two"), "one");
});

test("sdk:helpers retryAfterSeconds reads whole seconds, or null", () => {
  const of = (/** @type {Record<string, string>} */ h) =>
    retryAfterSeconds({ headers: new Headers(h) });
  assert.equal(of({ "retry-after": "1.2" }), 2);
  assert.equal(of({ "retry-after": "0" }), null);
  assert.equal(of({ "retry-after": "soon" }), null);
  assert.equal(of({}), null);
});

test("sdk:helpers mapBounded keeps order and its limit, and stops at halt", async () => {
  let running = 0;
  let most = 0;
  const double = async (/** @type {number} */ n) => {
    most = Math.max(most, ++running);
    await Promise.resolve();
    running -= 1;
    return n * 2;
  };
  assert.deepEqual(await mapBounded([1, 2, 3, 4], 2, double), [2, 4, 6, 8]);
  assert.equal(most, 2);
  assert.deepEqual(await mapBounded([1, 2, 3], 1, double, (r) => r === 4), [
    2,
    4,
    undefined,
  ]);
});

test("sdk:helpers schemaError names the first field that is wrong", () => {
  const schema = {
    type: "object",
    required: ["key"],
    additionalProperties: false,
    properties: {
      key: { type: "string", pattern: "^[A-Z]+$" },
      note: { type: "string", minLength: 1, maxLength: 3 },
      n: { type: "integer", minimum: 1 },
      on: { type: "boolean" },
      kind: { type: "string", enum: ["a", "b"] },
      tags: {
        type: "array",
        maxItems: 2,
        uniqueItems: true,
        items: { type: "string" },
      },
    },
  };
  /** @param {any} value */
  const reason = (value) =>
    schemaError(schema, value, "/t", { "^[A-Z]+$": "must be a key like ABC" })
      ?.reason ?? null;
  assert.equal(reason({ key: "ABC", note: "x", n: 1, on: true }), null);
  assert.equal(reason("ABC"), "/t must be an object");
  assert.equal(reason({}), "/t/key is required");
  assert.equal(reason({ key: "a" }), "/t/key must be a key like ABC");
  assert.equal(reason({ key: "A", other: 1 }), "/t/other is not allowed");
  assert.equal(reason({ key: "A", note: "" }), "/t/note must not be empty");
  assert.equal(reason({ key: "A", note: "long" }), "/t/note is too long");
  assert.equal(
    reason({ key: "A", n: 0 }),
    "/t/n must be a whole number of at least 1",
  );
  assert.equal(reason({ key: "A", on: "yes" }), "/t/on must be true or false");
  assert.equal(reason({ key: "A", kind: "c" }), "/t/kind must be one of a, b");
  assert.equal(
    reason({ key: "A", tags: ["x", "x"] }),
    "/t/tags must not repeat an item",
  );
  assert.equal(reason({ key: "A", tags: [1] }), "/t/tags/0 must be a string");
});
