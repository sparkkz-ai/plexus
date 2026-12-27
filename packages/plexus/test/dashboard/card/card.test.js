// Unit tests for the card's pure helpers (plan DB-3; ux/board.md section 3):
// tile rows, renderer matching, popup sections and file zones.

import assert from "node:assert/strict";
import test from "node:test";
import {
  linkRef,
  rememberUrls,
  safeUrl,
} from "../../../src/dashboard/shell/assets/card/links.js";
import {
  ageShort,
  filesInOrder,
  glanceLines,
  latestReportPath,
  limited,
  matchRenderer,
  partKey,
  partOpen,
  partOrder,
  popupSections,
  relatedFiles,
  runFiles,
  summaryRest,
  tileRows,
  viewUrl,
  wholeSeconds,
  zoneOf,
} from "../../../src/dashboard/shell/assets/card/model.js";

const NOW = Date.parse("2027-03-03T12:00:00Z");

/**
 * @param {Record<string, any>} [extra]
 */
const card = (extra = {}) => ({
  kind: "job:task",
  id: "job:node22",
  title: "Upgrade the build to Node 22",
  tile: "",
  status: "active",
  outcome: null,
  waiting_on: null,
  labels: [],
  refs: [],
  pending: false,
  attention: null,
  rank: null,
  ext: {},
  updated: "2027-03-03T09:00:00Z",
  ...extra,
});

test("plan:DB-3-1 tile rows: attention and pending in row 1, waiting text, chips capped at 4 then +n, id, age and outcome mark", () => {
  const rows = tileRows(
    card({
      kind: "job:review",
      status: "waiting",
      waiting_on: "CI runner image",
      labels: ["project:build", "ci"],
      project: "build",
      pending: true,
      attention: "Approve: Open the PR",
      refs: [
        { system: "github", kind: "issue", id: "o/a#1", role: "related" },
        { system: "github", kind: "pr", id: "o/a#412", role: "primary" },
        { system: "github", kind: "issue", id: "o/a#2", role: "related" },
        { system: "github", kind: "issue", id: "o/a#3", role: "related" },
      ],
    }),
    NOW,
  );
  assert.equal(rows.attention, "Approve: Open the PR");
  assert.equal(rows.pending, true);
  assert.equal(rows.text, "Waiting on CI runner image");
  assert.deepEqual(rows.chips, ["build", "review", "o/a#412", "o/a#1", "+2"]);
  assert.equal(rows.id, "node22");
  assert.equal(rows.age, "3h");
  assert.equal(rows.mark, null);

  const done = tileRows(
    card({ status: "done", outcome: "cancelled", tile: "Shipped" }),
    NOW,
  );
  assert.equal(done.text, "Shipped");
  assert.deepEqual(done.chips, []);
  assert.equal(done.mark, "✕");
  assert.equal(
    tileRows(card({ status: "done", outcome: "completed" }), NOW).mark,
    "✓",
  );
  assert.equal(
    tileRows(card({ status: "done", outcome: "dismissed" }), NOW).mark,
    "⊘",
  );
  assert.equal(tileRows(card(), NOW).text, null);
  assert.equal(
    tileRows(card({ id: "inbox:01JQ9D0000000000000000000A" }), NOW).id,
    "0000000A",
  );
});

test("plan:DB-3-2 ageShort gives minutes, hours and days", () => {
  assert.equal(ageShort("2027-03-03T11:59:30Z", NOW), "now");
  assert.equal(ageShort("2027-03-03T11:55:00Z", NOW), "5m");
  assert.equal(ageShort("2027-03-01T12:00:00Z", NOW), "2d");
});

test("plan:DB-3-3 a renderer kind matches by the plugin grammar, most specific first", () => {
  assert.equal(matchRenderer("job:review", ["review"]), "review");
  assert.equal(matchRenderer("job:review", ["job:review"]), "job:review");
  assert.equal(matchRenderer("job:task", ["review"]), null);
  assert.equal(
    matchRenderer("inbox:github/pr", ["inbox:github", "inbox:github/pr"]),
    "inbox:github/pr",
  );
  assert.equal(
    matchRenderer("inbox:github/pr", ["inbox:github"]),
    "inbox:github",
  );
  assert.equal(matchRenderer("inbox:githubx", ["inbox:github"]), null);
  assert.equal(matchRenderer("action:github", ["review"]), null);
});

test("plan:DB-3-4 popup sections keep the card's order, hide empty ones but Where I am and Next steps, and mark what can be edited", () => {
  const long = "x".repeat(20005);
  const log = Array.from({ length: 12 }, (_, i) => `- entry ${i + 1}`).join(
    "\n",
  );
  const sections = popupSections({
    sections: {
      Card: "One line",
      Summary: long,
      "Where I am": "",
      Decisions: "- 2027-03-02 Keep Node 20",
      Empty: "  ",
      Log: log,
    },
    sessions: [{}],
  });
  assert.deepEqual(
    sections.map((s) => [s.name, s.edit]),
    [
      ["Card", "line"],
      ["Summary", "section"],
      ["Where I am", "section"],
      ["Decisions", "decide"],
      ["Sessions", null],
      ["Log", null],
      ["Next steps", "section"],
    ],
  );
  const summary = sections[1];
  assert.equal(summary.text.length, 20000);
  assert.equal(summary.cut, true);
  assert.equal(sections[2].text, "");
  assert.equal(sections[2].cut, false);
  const lines = sections[5].text.split("\n");
  assert.deepEqual(
    [lines.length, lines[0], lines[9]],
    [10, "- entry 3", "- entry 12"],
  );
});

test("plan:DB-3-5 file zones: config folder, server-owned files and workspace files; attachments have no zone", () => {
  assert.equal(zoneOf("plexus.yaml", "config"), "config");
  assert.equal(zoneOf("config/board.yaml", "config"), "config");
  assert.equal(zoneOf("jobs/node22/job.md"), "server");
  assert.equal(zoneOf("jobs/node22/history.md"), "server");
  assert.equal(zoneOf("jobs/node22/runs/3/brief.md"), "server");
  assert.equal(zoneOf("STATE.md", "data"), "server");
  assert.equal(zoneOf("jobs/node22/notes/ci-images.md"), "workspace");
  assert.equal(zoneOf("jobs/node22/runs/3/work/src/a.js"), "workspace");
  assert.equal(zoneOf("jobs/node22/runs/3/attachments/shot.png"), null);
});

test("plan:DB-3-6 run files list work paths with a path and attachment names without one", () => {
  assert.deepEqual(
    runFiles("node22", {
      run: "3",
      work: ["build.log"],
      attachments: ["shot.png"],
    }),
    [
      {
        name: "build.log",
        path: "jobs/node22/runs/3/work/build.log",
        zone: "workspace",
      },
      { name: "shot.png", path: null, zone: null },
    ],
  );
});

test("fix:reminder-time a reminder time has no milliseconds, as the API's Timestamp requires", () => {
  const t = wholeSeconds(new Date("2027-03-10T09:00:00.123Z"));
  assert.equal(t, "2027-03-10T09:00:00Z");
  assert.match(t, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/);
});

test("plan:UI6-link the title links to the job's primary ref, whatever the type (UI-7: not only tickets and reviews); a job with no refs has none; only web URLs are followed", () => {
  const jira = { system: "jira", kind: "issue", id: "FW-1", role: "primary" };
  const pr = { system: "github", kind: "pr", id: "o/a#4", role: "primary" };
  assert.deepEqual(
    linkRef(
      card({ kind: "job:ticket", refs: [{ ...pr, role: "tracked" }, jira] }),
    ),
    jira,
  );
  assert.deepEqual(linkRef(card({ kind: "job:review", refs: [pr] })), pr);
  assert.equal(linkRef(card({ kind: "job:review", refs: [] })), null);
  assert.equal(
    linkRef(card({ id: "inbox:1", kind: "inbox:github", refs: [jira] })),
    null,
  );
  assert.equal(linkRef({ type: "ticket", refs: [jira] }), jira);
  assert.equal(
    safeUrl("https://x.atlassian.net/browse/FW-1"),
    "https://x.atlassian.net/browse/FW-1",
  );
  assert.equal(safeUrl("javascript:alert(1)"), null);
  assert.equal(safeUrl(null), null);
});

test("fix:link-primary the title links to the primary ref only when the job has one; a secondary ref is used only with no primary ref", () => {
  const slack = {
    system: "slack",
    kind: "message",
    id: "C1/1.2",
    role: "primary",
  };
  const pr = { system: "github", kind: "pr", id: "o/a#4", role: "related" };
  assert.deepEqual(
    linkRef(card({ kind: "job:fyi", refs: [pr, slack] })),
    slack,
  );
  rememberUrls([
    { ref: slack, url: null },
    { ref: pr, url: "https://github.com/o/a/pull/4" },
  ]);
  // The primary has no URL and a secondary does: still the primary.
  assert.deepEqual(
    linkRef(card({ kind: "job:alert", refs: [slack, pr] })),
    slack,
  );
  // No primary: the first secondary with a URL.
  const jira = { system: "jira", kind: "issue", id: "FW-9", role: "tracked" };
  rememberUrls([{ ref: jira, url: "https://x.atlassian.net/browse/FW-9" }]);
  const other = {
    system: "slack",
    kind: "message",
    id: "C2/3",
    role: "related",
  };
  assert.deepEqual(
    linkRef(card({ kind: "job:fyi", refs: [other, jira] })),
    jira,
  );
});

test("plan:UI6-files the Files list: job.md, reports (Review report for a review), briefs, notes and registered files, each with a View link only for .md and .txt", () => {
  const job = {
    id: "rev1",
    type: "review",
    runs: [
      { run: "2", status: "running" },
      { run: "1", status: "done" },
    ],
    notes: ["a.md", "b.json"],
    sections: {
      Files:
        "- Plan: runs/1/work/plan.md\n- Spec: /docs/spec.md\n- Same: runs/1/report.md\n- Up: ../other/x.txt",
    },
  };
  const files = relatedFiles(job);
  assert.deepEqual(
    files.map((f) => [f.label, f.path, f.view]),
    [
      ["Job file", "jobs/rev1/job.md", true],
      ["Same", "jobs/rev1/runs/1/report.md", true],
      ["Run 2 brief", "jobs/rev1/runs/2/brief.md", true],
      ["Run 1 brief", "jobs/rev1/runs/1/brief.md", true],
      ["Note: a.md", "jobs/rev1/notes/a.md", true],
      ["Note: b.json", "jobs/rev1/notes/b.json", false],
      ["Plan", "jobs/rev1/runs/1/work/plan.md", true],
      ["Spec", "docs/spec.md", true],
      ["Up", "jobs/other/x.txt", true],
    ],
  );
  const task = relatedFiles({ ...job, type: "task", sections: {} });
  assert.equal(task[1].label, "Run 1 report");
  assert.equal(latestReportPath(job), "jobs/rev1/runs/1/report.md");
  assert.equal(latestReportPath({ id: "x", runs: [] }), null);
  assert.equal(viewUrl("jobs/a b/n.md"), "/view?path=jobs%2Fa%20b%2Fn.md");
  assert.equal(viewUrl("jobs/a/data.json"), null);
  assert.equal(
    popupSections({ sections: { Files: "- x: y", Summary: "s" } }).some(
      (x) => x.name === "Files",
    ),
    false,
  );
});

test("plan:UI6-status tile rows carry the Status and Next lines when the card has them", () => {
  const rows = tileRows(
    card({ status_line: "Waiting on CI", next_line: "Merge it" }),
    NOW,
  );
  assert.equal(rows.statusLine, "Waiting on CI");
  assert.equal(rows.nextLine, "Merge it");
  const none = tileRows(card(), NOW);
  assert.equal(none.statusLine, null);
  assert.equal(none.nextLine, null);
});

test("plan:iter-card-status-next tile text: Card shows only without a Status line; Status replaces it", () => {
  const withCard = tileRows(card({ tile: "old card line" }), NOW);
  assert.equal(withCard.text, "old card line");
  const both = tileRows(
    card({ tile: "old card line", status_line: "design PR open" }),
    NOW,
  );
  assert.equal(both.text, null);
  assert.equal(both.statusLine, "design PR open");
  const waiting = tileRows(
    card({
      status: "waiting",
      waiting_on: "CI",
      status_line: "design PR open",
    }),
    NOW,
  );
  assert.equal(waiting.text, null);
});

test("plan:iter-popup-glance the at-a-glance lines are the Card line and the Summary's first Status and Next lines; the Summary drops only those", () => {
  const job = {
    sections: {
      Card: "PR open\nsecond line",
      Summary: "Intro.\n- Status: built\nNext: rerun\nStatus: older",
    },
  };
  assert.deepEqual(glanceLines(job), {
    card: "PR open",
    status: "built",
    next: "rerun",
  });
  assert.equal(summaryRest(job.sections.Summary), "Intro.\nStatus: older");
  assert.deepEqual(glanceLines({ sections: {} }), {
    card: null,
    status: null,
    next: null,
  });
});

test("plan:iter-popup-order parts: In flight and Plan for a project, Summary, the card's sections, then Links to Charter; a review leads with Files", () => {
  const sections = {
    Card: "c",
    Summary: "s",
    "Where I am": "",
    "Next steps": "",
    Report: "r",
    Decisions: "",
    Log: "- x",
  };
  const sessions = [{}];
  const tail = ["Links", "Outbox", "Runs", "Notes", "Reminders"];
  assert.deepEqual(partOrder({ type: "task", sections, sessions }), [
    "Summary",
    "Where I am",
    "Next steps",
    "Report",
    "Sessions",
    "Log",
    ...tail,
    "Files",
    "Charter",
  ]);
  assert.deepEqual(partOrder({ type: "review", sections, sessions }), [
    "Files",
    "Summary",
    "Where I am",
    "Next steps",
    "Report",
    "Sessions",
    "Log",
    ...tail,
    "Charter",
  ]);
  assert.deepEqual(
    partOrder({ type: "project", sections: { Plan: "p", Log: "- x" } }),
    [
      "In flight",
      "Plan",
      "Summary",
      "Decisions",
      "Log",
      ...tail,
      "Files",
      "Charter",
    ],
  );
});

test("plan:iter-popup-open parts start open only for Summary, In flight and a type's lead parts; a choice wins and a lead part keeps its own key", () => {
  assert.equal(partOpen("Summary", {}), true);
  assert.equal(partOpen("In flight", {}), true);
  assert.equal(partOpen("Files", {}), false);
  assert.equal(partOpen("Files", {}, "review"), true);
  assert.equal(partOpen("Summary", { Summary: false }), false);
  assert.equal(partOpen("Log", { Log: true }), true);
  assert.equal(partKey("Files", "review"), "review/Files");
  assert.equal(partKey("Files", "task"), "Files");
  assert.equal(partOpen("Files", { Files: true }, "review"), true);
  assert.equal(partOpen("Files", { "review/Files": false }, "review"), false);
  assert.equal(partOpen("Files", { "review/Files": false }, "task"), false);
});

test("plan:iter-popup-lists long lists: limited shows the first rows and counts the rest; Files put the job file, registered files and notes before run files, newest run first", () => {
  assert.deepEqual(limited([1, 2, 3], 2, false), { shown: [1, 2], hidden: 1 });
  assert.deepEqual(limited([1, 2, 3], 2, true), {
    shown: [1, 2, 3],
    hidden: 0,
  });
  const files = relatedFiles({
    id: "j",
    runs: [
      { run: "2", status: "running" },
      { run: "1", status: "done" },
    ],
    notes: ["a.md"],
    sections: { Files: "- Spec: /docs/spec.md" },
  });
  assert.deepEqual(
    filesInOrder(files).map((f) => f.label),
    [
      "Job file",
      "Spec",
      "Note: a.md",
      "Run 2 brief",
      "Run 1 report",
      "Run 1 brief",
    ],
  );
});
