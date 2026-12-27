// UI-6: registered files of a job (`job.addFile`, `job.removeFile`) and the
// containment every file path goes through.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import {
  dataPathOf,
  parseFiles,
  renderFiles,
} from "../../../src/core/jobs/files.js";
import { linkFile } from "../../helpers/index.js";
import { cardText, OPTS, openJobsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/** @param {import("./harness.js").JobsHarness} h */
async function withJob(h) {
  await h.put(
    "jobs/node22/job.md",
    cardText({ status: "active", title: "Node 22", rank: "a1" }),
  );
  await h.put("jobs/node22/runs/1/work/plan.md", "# Plan\n");
  await h.put("docs/spec.md", "# Spec\n");
}

test("plan:UI6-files the Files section lines parse and render back", () => {
  const files = [
    { label: "Plan", path: "runs/1/work/plan.md" },
    { label: "Spec", path: "/docs/spec: v2.md" },
  ];
  assert.deepEqual(parseFiles(renderFiles(files)), files);
  assert.equal(dataPathOf("jobs/a", "runs/1/x.md"), "jobs/a/runs/1/x.md");
  assert.equal(dataPathOf("jobs/a", "/docs/x.md"), "docs/x.md");
});

test(
  "plan:UI6-files job.addFile registers a file once, keeps the job-relative form, and job.removeFile stops listing it",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await withJob(h);
    const add = await h.ok("job.addFile", {
      id: "node22",
      path: "runs/1/work/plan.md",
      label: "Migration plan: v1",
    });
    assert.deepEqual(add.files, [
      { label: "Migration plan - v1", path: "runs/1/work/plan.md" },
    ]);
    // The same file by its data-folder path and by its absolute path.
    await h.ok("job.addFile", {
      id: "node22",
      path: path.join(h.w.dataDir, "docs", "spec.md"),
    });
    const again = await h.ok("job.addFile", {
      id: "node22",
      path: "/jobs/node22/runs/1/work/plan.md",
      label: "Plan",
    });
    assert.deepEqual(again.files, [
      { label: "Plan", path: "runs/1/work/plan.md" },
      { label: "spec.md", path: "/docs/spec.md" },
    ]);
    const shown = await h.ok("job.show", { id: "node22" });
    assert.match(shown.sections.Files, /- Plan: runs\/1\/work\/plan\.md/);
    assert.ok(
      h
        .events()
        .some((e) => e.type === "job.section" && e.data.section === "Files"),
    );

    const left = await h.ok("job.removeFile", {
      id: "node22",
      path: "runs/1/work/plan.md",
    });
    assert.deepEqual(left.files, [{ label: "spec.md", path: "/docs/spec.md" }]);
    refused(
      await h.call("job.removeFile", { id: "node22", path: "nope.md" }),
      "not_found",
    );
    refused(
      await h.call("job.setSection", {
        id: "node22",
        section: "Files",
        text: "- x: y",
      }),
      "invalid",
    );
  },
);

test(
  "plan:UI6-files job.addFile refuses a path outside the data folder, .plexus, .git, attachments, a folder link out, a directory and a missing file",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await withJob(h);
    const outside = path.join(h.w.dataDir, "..", "outside.md");
    await fs.writeFile(outside, "secret\n");
    await h.put("jobs/node22/runs/1/attachments/a.md", "x\n");
    await h.put(".plexus/state.md", "x\n");
    const elsewhere = path.join(h.w.dataDir, "..", "elsewhere");
    await fs.mkdir(elsewhere);
    await fs.writeFile(path.join(elsewhere, "deep.md"), "secret\n");
    await fs.symlink(
      elsewhere,
      path.join(h.w.dataDir, "jobs/node22/out"),
      "junction",
    );
    await fs.mkdir(path.join(h.w.dataDir, "jobs/node22/dir"), {
      recursive: true,
    });
    for (const p of [
      "../../../outside.md",
      "/../outside.md",
      outside,
      "C:\\Windows\\win.ini",
      "/.plexus/state.md",
      "/.git/config",
      "runs/1/attachments/a.md",
      "out/deep.md",
      "dir",
    ]) {
      const res = await h.call("job.addFile", { id: "node22", path: p });
      assert.equal(res.ok, false, p);
      assert.equal(res.error.code, "invalid", `${p}: ${JSON.stringify(res)}`);
    }
    refused(
      await h.call("job.addFile", { id: "node22", path: "missing.md" }),
      "not_found",
    );
    refused(
      await h.call("job.addFile", { id: "nojob", path: "x.md" }),
      "not_found",
    );
  },
);

test("plan:UI6-files job.addFile refuses a file link out", OPTS, async (t) => {
  const h = await openJobsHarness(t);
  await withJob(h);
  const outside = path.join(h.w.dataDir, "..", "outside.md");
  await fs.writeFile(outside, "secret\n");
  const link = path.join(h.w.dataDir, "jobs/node22/link.md");
  if (!(await linkFile(t, outside, link))) return;
  refused(
    await h.call("job.addFile", { id: "node22", path: "link.md" }),
    "invalid",
  );
});
