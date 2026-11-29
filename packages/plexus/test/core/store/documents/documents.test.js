import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkLogText,
  normaliseText,
  parseDocument,
  parseEntries,
  renderDocument,
  serialiseFrontMatter,
  setSection,
  writeDocument,
} from "../../../../src/core/store/documents/index.js";
import { createTempFolders } from "../../../helpers/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const EXAMPLES = path.resolve(
  __dirname,
  "../../../../../../spec/data/examples",
);

/** @param {string} rel */
function readExample(rel) {
  return fs.readFile(path.join(EXAMPLES, ...rel.split("/")), "utf8");
}

/** @param {() => unknown} fn */
function assertInvalid(fn) {
  assert.throws(fn, (/** @type {any} */ err) => err.code === "invalid");
}

const CONFORMING_EXAMPLES = [
  ["jobs/node22/job.md", "Job card"],
  ["jobs/node22/charter.md", "Charter"],
  ["jobs/node22/history.md", "History"],
  ["jobs/node22/notes/runner-image.md", "Note"],
  ["jobs/node22/runs/3/work/plan.md", "Work file"],
  [
    "jobs/node22/runs/3/work/proposals/ci-triage/custom/fragments/ci-triage.md",
    "Fragment",
  ],
  ["jobs/node22/runs/3/brief.md", "Brief"],
  ["journal/2027-03-03.md", "Journal day"],
  ["STATE.md", "Handover"],
  ["config-folder/config/profile.md", "Profile"],
  ["config-folder/custom/overlays/skills/send.md", "Overlay"],
  ["config-folder/custom/fragments/ci-triage.md", "Fragment"],
  ["config-folder/custom/fragments/review-tone.md", "Fragment"],
  ["config-folder/custom/CHANGES.md", "Change list"],
];

for (const [rel, kind] of CONFORMING_EXAMPLES) {
  test(`data:roundtrip ${rel}`, async () => {
    const text = await readExample(rel);
    const doc = parseDocument(text, kind);
    assert.equal(renderDocument(doc, kind), text);
  });
}

// SCR-006: these two examples do not follow the documents.md 1.2 serialiser
// rules. Move them into CONFORMING_EXAMPLES once SCR-006 merges.
const SCR_006_EXAMPLES = [
  ["jobs/node22/runs/3/report.md", "Report"],
  ["actions/2027-03/01JQ9C4RXT5N7Q2M8W0B3D6F9H.md", "Action snapshot"],
];

for (const [rel, kind] of SCR_006_EXAMPLES) {
  test(`data:roundtrip-pending-SCR-006 ${rel}`, async () => {
    const text = await readExample(rel);
    const doc = parseDocument(text, kind);
    const once = renderDocument(doc, kind);
    const reparsed = parseDocument(once, kind);
    assert.deepEqual(reparsed, doc);
    assert.equal(renderDocument(reparsed, kind), once);
  });
}

test("data:crlf-reads-as-lf", async () => {
  const text = await readExample("jobs/node22/job.md");
  const crlf = text.replace(/\n/g, "\r\n");
  assert.deepEqual(
    parseDocument(crlf, "Job card"),
    parseDocument(text, "Job card"),
  );
  assert.equal(
    renderDocument(parseDocument(crlf, "Job card"), "Job card"),
    text,
  );
});

test("data:cr-reads-as-lf", async () => {
  const text = await readExample("jobs/node22/job.md");
  const cr = text.replace(/\n/g, "\r");
  assert.deepEqual(
    parseDocument(cr, "Job card"),
    parseDocument(text, "Job card"),
  );
  assert.equal(renderDocument(parseDocument(cr, "Job card"), "Job card"), text);
});

test("data:bom-removed", async () => {
  const text = await readExample("jobs/node22/job.md");
  const doc = parseDocument(`\uFEFF${text}`, "Job card");
  assert.deepEqual(doc, parseDocument(text, "Job card"));
  assert.equal(renderDocument(doc, "Job card"), text);
  assert.equal(normaliseText("\uFEFFa\r\nb\rc"), "a\nb\nc");
});

test("data:duplicate-section-names-invalid", () => {
  assertInvalid(() => parseDocument("## A\n\nx\n\n## A\n\ny\n", "Note"));
  assertInvalid(() => parseDocument("## A\n\nx\n\n## A  \n", "Note"));
});

test("data:section-names-compared-exactly", () => {
  const doc = parseDocument("## A\n\nx\n\n## a\n\ny\n\n## A  b\n", "Note");
  assert.deepEqual(
    doc.sections.map((s) => s.name),
    ["A", "a", "A  b"],
  );
});

test("data:fenced-heading-not-a-section", () => {
  const text = [
    "## Notes",
    "",
    "```md",
    "## Inside backticks",
    "```",
    "~~~~",
    "## Inside tildes",
    "~~~",
    "## Still inside: shorter close does not close",
    "~~~~~",
    "",
    "## After",
    "",
    "done",
    "",
  ].join("\n");
  const doc = parseDocument(text, "Note");
  assert.deepEqual(
    doc.sections.map((s) => s.name),
    ["Notes", "After"],
  );
  assert.match(doc.sections[0].body, /## Inside backticks/);
  assert.match(doc.sections[0].body, /## Still inside/);
});

test("data:fence-duplicate-heading-not-duplicate", () => {
  const doc = parseDocument("## A\n\n```\n## A\n```\n", "Note");
  assert.equal(doc.sections.length, 1);
});

test("data:unclosed-fence-runs-to-end", () => {
  const doc = parseDocument("## A\n\n   ```\n## B\n", "Note");
  assert.deepEqual(
    doc.sections.map((s) => s.name),
    ["A"],
  );
});

test("data:indented-four-spaces-is-not-a-fence", () => {
  const doc = parseDocument("## A\n\n    ```\n## B\n\nx\n", "Note");
  assert.deepEqual(
    doc.sections.map((s) => s.name),
    ["A", "B"],
  );
});

test("data:h1-and-h3-are-not-sections", () => {
  const doc = parseDocument(
    "# Title\n\n## A\n\n### Sub\n\n#### Deep\n",
    "Note",
  );
  assert.equal(doc.preamble, "# Title\n\n");
  assert.deepEqual(doc.sections, [{ name: "A", body: "### Sub\n\n#### Deep" }]);
});

test("data:heading-name-rules", () => {
  const doc = parseDocument(
    "## Notes ##\n\n##   Spaced name \t\n\n## C#\n\n##NoSpace\n",
    "Note",
  );
  assert.deepEqual(
    doc.sections.map((s) => s.name),
    ["Notes", "Spaced name", "C#"],
  );
  assert.equal(doc.sections[2].body, "##NoSpace");
});

test("data:body-normalised-and-empty-section-rendered", () => {
  const doc = parseDocument("## A\n\n\n\nx\n\n\n## B\n## C\n\ny\n", "Note");
  assert.deepEqual(doc.sections, [
    { name: "A", body: "x" },
    { name: "B", body: "" },
    { name: "C", body: "y" },
  ]);
  assert.equal(renderDocument(doc, "Note"), "## A\n\nx\n\n## B\n\n## C\n\ny\n");
  assert.equal(
    renderDocument(
      { frontMatter: null, preamble: "", sections: [{ name: "Z", body: "" }] },
      "Note",
    ),
    "## Z\n",
  );
});

test("data:front-matter-duplicate-keys-invalid", () => {
  assertInvalid(() =>
    parseDocument("---\ntitle: a\ntitle: b\n---\n## Goal\n\nx\n", "Brief"),
  );
});

test("data:front-matter-must-be-mapping", () => {
  assertInvalid(() => parseDocument("---\n- a\n---\n## Goal\n\nx\n", "Brief"));
  assertInvalid(() => parseDocument("---\n---\n## Goal\n\nx\n", "Brief"));
});

test("data:front-matter-required", async () => {
  const text = await readExample("jobs/node22/job.md");
  const body = text.slice(text.indexOf("## Card"));
  assertInvalid(() => parseDocument(body, "Job card"));
  const unclosed = text.slice(0, text.indexOf("\n---\n") + 1);
  assertInvalid(() => parseDocument(unclosed, "Job card"));
});

test("data:brief-front-matter-optional", () => {
  const doc = parseDocument("# Brief: x\n\n## Goal\n\nDo it.\n", "Brief");
  assert.deepEqual(doc.frontMatter, {});
  assertInvalid(() => parseDocument("## Context\n\nno goal\n", "Brief"));
});

test("data:front-matter-unknown-key-invalid", () => {
  assertInvalid(() =>
    parseDocument("---\ntitle: a\nsurprise: 1\n---\n## Goal\n\nx\n", "Brief"),
  );
});

test("data:front-matter-ext-kept", () => {
  const text =
    "---\ntitle: a\next: {other-plugin: {zeta: 1, alpha: [x, y]}}\n---\n## Goal\n\nx\n";
  const doc = parseDocument(text, "Brief");
  assert.deepEqual(/** @type {any} */ (doc.frontMatter).ext, {
    "other-plugin": { zeta: 1, alpha: ["x", "y"] },
  });
  assert.equal(renderDocument(doc, "Brief"), text);
});

test("data:front-matter-key-order-schema-then-ext", () => {
  const out = serialiseFrontMatter(
    {
      ext: {},
      rank: "a0V",
      created: "2027-03-02T09:14:00+00:00",
      labels: [],
      refs: [
        { role: "primary", id: "o/r#1", kind: "pr", system: "github" },
        { role: "related", id: "o/r#2", kind: "issue", system: "github" },
      ],
      title: "T",
      status: "active",
      type: "task",
    },
    "Job card",
  );
  assert.equal(
    out,
    "type: task\nstatus: active\ntitle: T\nrefs:\n  - {system: github, kind: pr, id: o/r#1, role: primary}\n  - {system: github, kind: issue, id: o/r#2, role: related}\nlabels: []\nrank: a0V\ncreated: 2027-03-02T09:14:00+00:00\next: {}\n",
  );
});

test("data:front-matter-flow-fits-in-100", () => {
  const at100 = serialiseFrontMatter(
    { title: "a", ext: { plug: { k: "x".repeat(95) } } },
    "Brief",
  );
  assert.equal(at100, `title: a\next:\n  plug: {k: ${"x".repeat(95)}}\n`);
  const at101 = serialiseFrontMatter(
    { title: "a", ext: { plug: { k: "x".repeat(96) } } },
    "Brief",
  );
  assert.equal(at101, `title: a\next:\n  plug:\n    k: ${"x".repeat(96)}\n`);
});

test("data:entries-parse", () => {
  assert.deepEqual(
    parseEntries("- 2027-03-02 one\n  more\n\n  after blank\n- 2027-03-03 two"),
    ["- 2027-03-02 one\n  more\n\n  after blank", "- 2027-03-03 two"],
  );
  assertInvalid(() => parseEntries("- a\nloose text"));
});

test("data:entry-list-text-after-list-invalid", async () => {
  const text = await readExample("jobs/node22/job.md");
  const bad = text.replace(
    "- 2027-03-03 Pin the lockfile format to version 3.\n",
    "- 2027-03-03 Pin the lockfile format to version 3.\nStray text.\n",
  );
  assertInvalid(() => parseDocument(bad, "Job card"));
});

test("data:set-section-rewrites-only-that-section", async () => {
  const text = await readExample("jobs/node22/job.md");
  const edited = text
    .replace("## Summary\n\n", "## Summary\n\n\n\n")
    .replace("separately.\n\n## Where", "separately.\n\n\n## Where");
  const out = setSection(edited, "Job card", "Card", "New card line.");
  assert.equal(
    out,
    edited.replace(
      "PR #412 open; waiting for the CI runner image.",
      "New card line.",
    ),
  );
});

test("data:set-section-last-and-empty", async () => {
  const text = await readExample("jobs/node22/charter.md");
  const out = setSection(text, "Charter", "Sessions", "");
  assert.ok(
    out.endsWith(
      "## Current state\n\nWaiting for the CI runner image. Nothing running.\n\n## Sessions\n",
    ),
  );
  const back = setSection(out, "Charter", "Current state", "");
  assert.ok(back.endsWith("## Current state\n\n## Sessions\n"));
});

test("data:set-section-inserts-at-canonical-position", () => {
  const base =
    "---\ntype: task\nstatus: active\ntitle: T\nrefs: []\nlabels: []\nrank: a0V\ncreated: 2027-03-02T09:14:00+00:00\next: {}\n---\n## Summary\n\nS\n\n## Next steps\n\nN\n\n## Log\n\n- 2027-03-02 09:14 created: T\n";
  const jobType = {
    sections: [
      { name: "Findings", mode: "replace" },
      { name: "Review rounds", mode: "append" },
    ],
  };
  let out = setSection(base, "Job card", "Where I am", "W", { jobType });
  assert.match(out, /## Summary\n\nS\n\n## Where I am\n\nW\n\n## Next steps/);
  out = setSection(out, "Job card", "Card", "C", { jobType });
  assert.match(out, /---\n## Card\n\nC\n\n## Summary/);
  out = setSection(out, "Job card", "Review rounds", "- 2027-03-02 r1", {
    jobType,
  });
  out = setSection(out, "Job card", "Findings", "F", { jobType });
  assert.match(
    out,
    /## Next steps\n\nN\n\n## Findings\n\nF\n\n## Review rounds\n\n- 2027-03-02 r1\n\n## Log/,
  );
  out = setSection(out, "Job card", "Decisions", "- 2027-03-02 D", {
    jobType,
  });
  assert.match(
    out,
    /## Review rounds\n\n- 2027-03-02 r1\n\n## Decisions\n\n- 2027-03-02 D\n\n## Log/,
  );
  assert.ok(out.endsWith("- 2027-03-02 09:14 created: T\n"));
});

test("data:set-section-after-last-section", () => {
  const fm = "---\ncreated: 2027-03-02T09:20:00+00:00\next: {}\n---\n";
  const out = setSection(
    `${fm}## Instructions\n\nI\n`,
    "Charter",
    "Sessions",
    "- s",
  );
  assert.equal(out, `${fm}## Instructions\n\nI\n\n## Sessions\n\n- s\n`);
});

test("data:unknown-sections-kept-in-place", async () => {
  const text = await readExample("jobs/node22/job.md");
  const withExtra = text.replace(
    "## Decisions",
    "## Scratch\n\nkeep me\n\n## Decisions",
  );
  const doc = parseDocument(withExtra, "Job card");
  assert.equal(renderDocument(doc, "Job card"), withExtra);
  const out = setSection(withExtra, "Job card", "Card", "x");
  assert.match(out, /## Scratch\n\nkeep me\n\n## Decisions/);
});

test("data:report-sections", async () => {
  const text = await readExample("jobs/node22/runs/3/report.md");
  assertInvalid(() =>
    parseDocument(text.replace("## Evidence", "## Proof"), "Report"),
  );
  assertInvalid(() =>
    parseDocument(
      text.replace("None.\n\n## Proposed", "\n## Proposed"),
      "Report",
    ),
  );
  assertInvalid(() =>
    parseDocument(text.replace("result: done", "result: failed"), "Report"),
  );
  const swapped = text
    .replace("## Open questions", "## TMP")
    .replace("## Proposed outward actions", "## Open questions")
    .replace("## TMP", "## Proposed outward actions");
  assertInvalid(() => parseDocument(swapped, "Report"));
  parseDocument(`${text}\n## Extra\n\nfine\n`, "Report");
});

// ---- Size limits (documents.md 1.5) ----

/** @param {string} s */
const bytes = (s) => Buffer.byteLength(s, "utf8");

/**
 * Builds prefix + filler + suffix with exactly `total` UTF-8 bytes.
 * @param {string} prefix
 * @param {string} suffix
 * @param {number} total
 */
function padTo(prefix, suffix, total) {
  return prefix + "x".repeat(total - bytes(prefix) - bytes(suffix)) + suffix;
}

const JOB_FM =
  "---\ntype: task\nstatus: active\ntitle: T\nrefs: []\nlabels: []\nrank: a0V\ncreated: 2027-03-02T09:14:00+00:00\next: {}\n---\n";

/**
 * @param {Record<string, string>} sections
 * @param {string} [fm]
 */
function jobText(sections, fm = JOB_FM) {
  const parts = Object.entries(sections).map(([n, b]) => `## ${n}\n\n${b}\n`);
  return fm + parts.join("\n");
}

/**
 * Asserts a write at the bound succeeds and one past it fails with
 * `invalid` leaving the file unchanged.
 * @param {import("node:test").TestContext} t
 * @param {string} kind
 * @param {string} atBound
 * @param {string} pastBound
 * @param {object} [options]
 */
async function assertBound(t, kind, atBound, pastBound, options) {
  const { rootDir } = await createTempFolders(t);
  await fs.mkdir(rootDir, { recursive: true });
  const file = path.join(rootDir, "doc.md");
  await writeDocument(file, atBound, kind, options);
  assert.equal(await fs.readFile(file, "utf8"), atBound);
  await assert.rejects(writeDocument(file, pastBound, kind, options), {
    code: "invalid",
  });
  assert.equal(await fs.readFile(file, "utf8"), atBound);
}

test("data:limit job.md 64 KiB", async (t) => {
  const prefix = `${jobText({ Card: "c" })}\n## Scratch\n\n`;
  await assertBound(
    t,
    "Job card",
    padTo(prefix, "\n", 65536),
    padTo(prefix, "\n", 65537),
  );
});

test("data:limit refused write of a new file creates nothing", async (t) => {
  const { rootDir } = await createTempFolders(t);
  await fs.mkdir(rootDir, { recursive: true });
  const file = path.join(rootDir, "job.md");
  await assert.rejects(
    writeDocument(file, jobText({ Card: "x".repeat(161) }), "Job card"),
    { code: "invalid" },
  );
  await assert.rejects(fs.stat(file), { code: "ENOENT" });
});

test("data:limit Card one line 160 characters", async (t) => {
  await assertBound(
    t,
    "Job card",
    jobText({ Card: "😀".repeat(160) }),
    jobText({ Card: "😀".repeat(161) }),
  );
  await assertBound(
    t,
    "Job card",
    jobText({ Card: "one" }),
    jobText({ Card: "one\ntwo" }),
  );
});

test("data:limit Summary 2000 characters", async (t) => {
  await assertBound(
    t,
    "Job card",
    jobText({ Summary: "😀".repeat(2000) }),
    jobText({ Summary: "😀".repeat(2001) }),
  );
});

test("data:limit Where I am 4000 characters", async (t) => {
  await assertBound(
    t,
    "Job card",
    jobText({ "Where I am": "y".repeat(4000) }),
    jobText({ "Where I am": "y".repeat(4001) }),
  );
});

test("data:limit Next steps 4000 characters", async (t) => {
  await assertBound(
    t,
    "Job card",
    jobText({ "Next steps": "y".repeat(4000) }),
    jobText({ "Next steps": "y".repeat(4001) }),
  );
});

test("data:limit job type replace section default 4000", async (t) => {
  const jobType = { sections: [{ name: "Findings", mode: "replace" }] };
  await assertBound(
    t,
    "Job card",
    jobText({ Findings: "f".repeat(4000) }),
    jobText({ Findings: "f".repeat(4001) }),
    { jobType },
  );
});

test("data:limit job type replace section its limit", async (t) => {
  const jobType = {
    sections: [
      { name: "Findings", mode: "replace", limit: 8000 },
      { name: "Review rounds", mode: "append", keep: 10 },
    ],
  };
  await assertBound(
    t,
    "Job card",
    jobText({ Findings: "f".repeat(8000) }),
    jobText({ Findings: "f".repeat(8001) }),
    { jobType },
  );
});

test("data:limit one decision entry 1000 characters one line", async (t) => {
  const prefix = "- 2027-03-02 ";
  await assertBound(
    t,
    "Job card",
    jobText({ Decisions: prefix + "d".repeat(1000) }),
    jobText({ Decisions: prefix + "d".repeat(1001) }),
  );
  await assertBound(
    t,
    "Job card",
    jobText({ Decisions: `${prefix}one` }),
    jobText({ Decisions: `${prefix}one\n  two` }),
  );
});

test("data:limit one log text 300 characters one line", () => {
  checkLogText("l".repeat(300));
  assertInvalid(() => checkLogText("l".repeat(301)));
  assertInvalid(() => checkLogText("one\ntwo"));
});

test("data:limit title 120 characters", async (t) => {
  await assertBound(
    t,
    "Job card",
    jobText(
      { Card: "c" },
      JOB_FM.replace("title: T", `title: ${"t".repeat(120)}`),
    ),
    jobText(
      { Card: "c" },
      JOB_FM.replace("title: T", `title: ${"t".repeat(121)}`),
    ),
  );
});

const CHARTER_FM = "---\ncreated: 2027-03-02T09:20:00+00:00\next: {}\n---\n";

test("data:limit charter Instructions 8000 characters", async (t) => {
  await assertBound(
    t,
    "Charter",
    `${CHARTER_FM}## Instructions\n\n${"i".repeat(8000)}\n`,
    `${CHARTER_FM}## Instructions\n\n${"i".repeat(8001)}\n`,
  );
});

test("data:limit charter Current state 4000 characters", async (t) => {
  await assertBound(
    t,
    "Charter",
    `${CHARTER_FM}## Current state\n\n${"s".repeat(4000)}\n`,
    `${CHARTER_FM}## Current state\n\n${"s".repeat(4001)}\n`,
  );
});

test("data:limit brief.md 64 KiB", async (t) => {
  await assertBound(
    t,
    "Brief",
    padTo("## Goal\n\n", "\n", 65536),
    padTo("## Goal\n\n", "\n", 65537),
  );
});

test("data:limit report.md 128 KiB", async (t) => {
  const text = await readExample("jobs/node22/runs/3/report.md");
  const prefix = `${text}\n## Extra\n\n`;
  await assertBound(
    t,
    "Report",
    padTo(prefix, "\n", 131072),
    padTo(prefix, "\n", 131073),
  );
});

test("data:limit STATE.md 32 KiB", async (t) => {
  await assertBound(
    t,
    "Handover",
    padTo("# Orchestrator handover\n\n", "\n", 32768),
    padTo("# Orchestrator handover\n\n", "\n", 32769),
  );
});

test("data:limit config/profile.md 16 KiB", async (t) => {
  await assertBound(
    t,
    "Profile",
    padTo("# Profile\n\n", "\n", 16384),
    padTo("# Profile\n\n", "\n", 16385),
  );
});

test("data:invalid-document-write-changes-nothing", async (t) => {
  const { rootDir } = await createTempFolders(t);
  await fs.mkdir(rootDir, { recursive: true });
  const file = path.join(rootDir, "doc.md");
  const good = "## A\n\nx\n";
  await writeDocument(file, good, "Note");
  await assert.rejects(writeDocument(file, "## A\n\n## A\n", "Note"), {
    code: "invalid",
  });
  assert.equal(await fs.readFile(file, "utf8"), good);
});
