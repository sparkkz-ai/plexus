// Unit tests for the pure rules of the config proposals list and view
// (ux/proposals.md sections 1 and 2, plan DB-9).

import assert from "node:assert/strict";
import test from "node:test";
import {
  conflictMessage,
  diffRows,
  gitCommands,
  orderFiles,
  PROTECTED_NOTES,
  proposedPath,
  sortProposals,
  tierBadge,
  tierLine,
} from "../../../src/dashboard/shell/assets/proposals-data.js";

/**
 * A proposal with the fields the rules read.
 * @param {Record<string, any>} fields
 * @returns {any}
 */
const proposal = (fields = {}) => ({
  id: "01JQ9D0000000000000000000A",
  job: "node22",
  run: "3",
  name: "release-notes-skill",
  state: "proposed",
  tier: "custom",
  files: [],
  decision: null,
  commit: null,
  created: "2027-03-03T10:00:00Z",
  updated: "2027-03-03T10:00:00Z",
  ...fields,
});

const AUTO_DECISION = {
  by: "policy",
  via: "auto",
  at: "2027-03-03T10:00:00Z",
  note: null,
};

test("plan:DB-9-3 the Proposed tab lists oldest first; Applied and Rejected newest first", () => {
  const a = proposal({ id: "a", created: "2027-03-03T10:00:00Z" });
  const b = proposal({ id: "b", created: "2027-03-03T11:00:00Z" });
  const c = proposal({ id: "c", created: "2027-03-03T09:00:00Z" });
  const ids = (/** @type {any[]} */ list) => list.map((p) => p.id);
  assert.deepEqual(ids(sortProposals([b, a, c], "proposed")), ["c", "a", "b"]);
  assert.deepEqual(ids(sortProposals([c, a, b], "applied")), ["b", "a", "c"]);
  assert.deepEqual(ids(sortProposals([a, c, b], "rejected")), ["b", "a", "c"]);
});

test("plan:DB-9-4 the tier badge is PROTECTED or CUSTOM, and AUTO for a proposal applied by auto", () => {
  assert.equal(tierBadge(proposal({ tier: "protected" })), "PROTECTED");
  assert.equal(tierBadge(proposal({ tier: "custom" })), "CUSTOM");
  assert.equal(
    tierBadge(proposal({ state: "applied", decision: AUTO_DECISION })),
    "AUTO",
  );
});

test("plan:DB-9-5 the tier line follows the tier and the decision", () => {
  const prot = proposal({
    tier: "protected",
    files: [{ path: "custom/skills/x/SKILL.md" }, { path: "plexus.yaml" }],
  });
  assert.equal(
    tierLine(prot),
    "Always needs your approval: this proposal changes plexus.yaml.",
  );
  assert.equal(tierLine(proposal()), "Needs your approval");
  assert.equal(
    tierLine(proposal({ state: "applied", decision: AUTO_DECISION })),
    "Applied by policy: custom proposals are set to auto",
  );
});

test("plan:DB-9-6 protected files come first with their fixed text; the rest keep the server's order", () => {
  const files = [
    { path: "custom/skills/b/SKILL.md" },
    { path: "custom/ui/tokens.css" },
    { path: "config/settings.yaml" },
    { path: "plexus.yaml" },
  ];
  assert.deepEqual(
    orderFiles(/** @type {any} */ (files)).map((f) => f.path),
    [
      "plexus.yaml",
      "custom/ui/tokens.css",
      "custom/skills/b/SKILL.md",
      "config/settings.yaml",
    ],
  );
  assert.equal(
    PROTECTED_NOTES["plexus.yaml"],
    "Send policy, plugins, packages, approval or retention settings.",
  );
  assert.equal(
    PROTECTED_NOTES["custom/ui/tokens.css"],
    "Dashboard colours used in this page.",
  );
});

test("plan:DB-9-7 diff rows carry line numbers and the + and - markers; file headers are dropped", () => {
  const diff = [
    "--- a/plexus.yaml",
    "+++ b/plexus.yaml",
    "@@ -12,3 +12,3 @@",
    " send_policy:",
    "   github:",
    "-    mode: ask",
    "+    mode: auto",
    "",
  ].join("\n");
  assert.deepEqual(diffRows(diff), [
    { kind: "hunk", no: null, marker: "", text: "@@ -12,3 +12,3 @@" },
    { kind: "context", no: 12, marker: " ", text: "send_policy:" },
    { kind: "context", no: 13, marker: " ", text: "  github:" },
    { kind: "del", no: 14, marker: "-", text: "    mode: ask" },
    { kind: "add", no: 14, marker: "+", text: "    mode: auto" },
  ]);
  // A new file is all additions; an added "---" line is content, not a header.
  const added = diffRows(
    [
      "--- /dev/null",
      "+++ b/x.md",
      "@@ -0,0 +1,2 @@",
      "+---",
      "+name: x",
      "",
    ].join("\n"),
  );
  assert.deepEqual(
    added.filter((r) => r.kind !== "hunk").map((r) => [r.no, r.marker, r.text]),
    [
      [1, "+", "---"],
      [2, "+", "name: x"],
    ],
  );
});

test("plan:DB-9-8 the proposed file is in the run's work folder, or the job's notes when run is null", () => {
  assert.equal(
    proposedPath(proposal(), "custom/skills/x/SKILL.md"),
    "jobs/node22/runs/3/work/proposals/release-notes-skill/custom/skills/x/SKILL.md",
  );
  assert.equal(
    proposedPath(proposal({ run: null }), "plexus.yaml"),
    "jobs/node22/notes/proposals/release-notes-skill/plexus.yaml",
  );
});

test("plan:DB-9-9 a conflict with details.current reloads; with details.paths it names the paths", () => {
  assert.deepEqual(conflictMessage({ current: "ab".repeat(32) }), {
    reload: true,
    text: "The proposal changed after you opened it. Review it again.",
  });
  assert.deepEqual(conflictMessage({ paths: ["plexus.yaml", "custom/a.md"] }), {
    reload: false,
    text: "These files changed since the proposal: plexus.yaml, custom/a.md. The agent must propose again.",
  });
});

test("plan:DB-9-10 a policy-applied commit offers git show and git revert", () => {
  assert.deepEqual(gitCommands("4f2a9c1"), [
    "git show 4f2a9c1",
    "git revert 4f2a9c1",
  ]);
});
