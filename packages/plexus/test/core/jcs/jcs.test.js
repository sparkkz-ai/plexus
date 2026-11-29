import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  canonicalize,
  canonicalizeActionContent,
} from "../../../src/core/jcs/canonicalize.js";
import {
  canonicalizeActionContent as canonicalizeActionContentFromIndex,
  contentSha256,
  jcsSha256,
  sha256Hex,
} from "../../../src/core/jcs/index.js";

test("api:V7 test vector in README.md 3", () => {
  const input = {
    integration: "github",
    action: "comment",
    target: { repo: "example-org/app", number: 412 },
    content: "Rebased on main; CI is green.",
  };

  const expectedJcs =
    '{"action":"comment","content":"Rebased on main; CI is green.","integration":"github","target":{"number":412,"repo":"example-org/app"}}';
  const expectedSha256 =
    "295b0256cf4e6515a0cee27752aa63c1258610a0bae3250f3f972fcb3bae3944";

  assert.equal(canonicalize(input), expectedJcs);
  assert.equal(canonicalizeActionContent(input), expectedJcs);
  assert.equal(canonicalizeActionContentFromIndex(input), expectedJcs);
  assert.equal(contentSha256(input), expectedSha256);
  assert.equal(jcsSha256(input), expectedSha256);

  // Extra fields on payload are ignored and produce the exact same digest
  const payloadWithExtras = {
    ...input,
    id: "01JQ9C4RXT2M8B5K7Q3W1Z6Y0D",
    job: "my-job",
    summary: "Rebase on main",
    state: "approved",
  };
  assert.equal(contentSha256(payloadWithExtras), expectedSha256);
  assert.equal(canonicalizeActionContent(payloadWithExtras), expectedJcs);
});

test("api:JCS-01 canonicalize sorts keys by UTF-16 code units", () => {
  // Test basic sorting
  const obj1 = { z: 1, a: 2, m: 3 };
  assert.equal(canonicalize(obj1), '{"a":2,"m":3,"z":1}');

  // Test numbers as keys (should sort as UTF-16 code units: "10" before "2")
  const obj2 = { 2: 2, 10: 10, 1: 1 };
  assert.equal(canonicalize(obj2), '{"1":1,"10":10,"2":2}');

  // Test Astral vs BMP characters
  // \uD83D\uDE00 (high surrogate 0xD83D) vs \uE000 (code unit 0xE000)
  // 0xD83D < 0xE000, so emoji comes before \uE000 in UTF-16 code unit ordering
  const obj3 = { "\uE000": 1, "\uD83D\uDE00": 2 };
  assert.equal(canonicalize(obj3), '{"\uD83D\uDE00":2,"\uE000":1}');
});

test("api:JCS-02 canonicalize formats numbers per ES6/IEEE-754 shortest form and serializes -0 as 0", () => {
  assert.equal(canonicalize(-0), "0");
  assert.equal(canonicalize(0), "0");
  assert.equal(canonicalize(100), "100");
  assert.equal(canonicalize(-42.5), "-42.5");
  assert.equal(canonicalize(1e21), "1e+21");
  assert.equal(canonicalize(1e-7), "1e-7");

  // Inside object
  assert.equal(canonicalize({ zero: -0, num: 1.23 }), '{"num":1.23,"zero":0}');
});

test("api:JCS-03 canonicalize throws TypeError on NaN, Infinity, -Infinity", () => {
  assert.throws(() => canonicalize(NaN), TypeError);
  assert.throws(() => canonicalize(Infinity), TypeError);
  assert.throws(() => canonicalize(-Infinity), TypeError);
  assert.throws(() => canonicalize({ invalid: NaN }), TypeError);
  assert.throws(() => canonicalize([Infinity]), TypeError);
});

test("api:JCS-04 canonicalize throws TypeError on lone surrogates", () => {
  assert.throws(() => canonicalize("\uD800"), TypeError);
  assert.throws(() => canonicalize("\uDFFF"), TypeError);
  assert.throws(() => canonicalize("valid\uD800lone"), TypeError);

  // Valid surrogate pairs must succeed
  assert.equal(canonicalize("hello 😀 world"), '"hello 😀 world"');
});

test("api:JCS-05 canonicalize omits undefined, function, and symbol object properties and converts undefined in arrays to null", () => {
  const obj = {
    a: 1,
    b: undefined,
    c: () => {},
    d: Symbol("x"),
    e: "keep",
  };
  assert.equal(canonicalize(obj), '{"a":1,"e":"keep"}');

  const arr = [1, undefined, () => {}, Symbol("x"), "keep"];
  assert.equal(canonicalize(arr), '[1,null,null,null,"keep"]');

  // Root undefined / function / symbol returns undefined
  assert.equal(canonicalize(undefined), undefined);
  assert.equal(
    canonicalize(() => {}),
    undefined,
  );
  assert.equal(canonicalize(Symbol("x")), undefined);
});

test("api:JCS-06 canonicalize handles primitives, nested arrays, and objects", () => {
  assert.equal(canonicalize(null), "null");
  assert.equal(canonicalize(true), "true");
  assert.equal(canonicalize(false), "false");
  assert.equal(
    canonicalize('string with "escapes" and \n\t\\'),
    '"string with \\"escapes\\" and \\n\\t\\\\"',
  );
  assert.equal(canonicalize([]), "[]");
  assert.equal(canonicalize({}), "{}");
  assert.equal(
    canonicalize({ nested: { arr: [1, 2, {}] } }),
    '{"nested":{"arr":[1,2,{}]}}',
  );
});

test("api:JCS-07 sha256Hex produces lowercase 64-hex SHA-256", () => {
  assert.equal(
    sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    sha256Hex("hello world"),
    "b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9",
  );
});

test("api:JCS-08 jcsSha256 produces SHA-256 of canonical JSON", () => {
  const hash1 = jcsSha256({ b: 1, a: 2 });
  const hash2 = sha256Hex('{"a":2,"b":1}');
  assert.equal(hash1, hash2);
});

test("api:JCS-09 canonicalize.js has zero node:* imports (browser-safe)", () => {
  const canonicalizePath = path.resolve(
    import.meta.dirname,
    "../../../src/core/jcs/canonicalize.js",
  );
  const content = fs.readFileSync(canonicalizePath, "utf8");
  assert.ok(
    !content.includes("node:"),
    "canonicalize.js must not import node:* modules",
  );
  assert.ok(
    !content.includes("require("),
    "canonicalize.js must not call require",
  );
  assert.ok(
    !content.includes("import crypto"),
    "canonicalize.js must not import crypto",
  );
});

test("api:JCS-10 contentSha256 and canonicalizeActionContent validate payload structure and project fields", () => {
  const base = {
    integration: "slack",
    action: "post_message",
    target: { channel: "dev" },
    content: "hello",
  };

  // Structured content: null, object, array, number, boolean
  assert.doesNotThrow(() =>
    canonicalizeActionContent({ ...base, content: null }),
  );
  assert.doesNotThrow(() =>
    canonicalizeActionContent({
      ...base,
      content: { text: "hi", attachments: [1, 2] },
    }),
  );
  assert.doesNotThrow(() =>
    canonicalizeActionContent({ ...base, content: ["a", "b"] }),
  );
  assert.doesNotThrow(() =>
    canonicalizeActionContent({ ...base, content: 123 }),
  );
  assert.doesNotThrow(() =>
    canonicalizeActionContent({ ...base, content: true }),
  );

  // Rejections: non-object payload
  assert.throws(() => canonicalizeActionContent(null), TypeError);
  assert.throws(() => canonicalizeActionContent("str"), TypeError);
  assert.throws(() => canonicalizeActionContent([base]), TypeError);

  // Rejections: missing / invalid fields
  assert.throws(
    () => canonicalizeActionContent({ ...base, integration: 123 }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, action: null }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, target: null }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, target: "channel" }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, target: [1, 2] }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, content: undefined }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, content: () => {} }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, content: Symbol("x") }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, content: NaN }),
    TypeError,
  );
  assert.throws(
    () => canonicalizeActionContent({ ...base, content: "\uD800" }),
    TypeError,
  );

  // contentSha256 throws TypeError on invalid inputs
  assert.throws(() => contentSha256(null), TypeError);
  assert.throws(
    () => contentSha256({ ...base, target: "not-object" }),
    TypeError,
  );
  assert.throws(
    () => contentSha256({ ...base, content: undefined }),
    TypeError,
  );
});
