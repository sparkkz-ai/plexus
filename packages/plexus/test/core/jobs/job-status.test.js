// UI-6: `job.setSection` with Status and Next sets one line of the Summary.

import assert from "node:assert/strict";
import test from "node:test";
import { cardText, OPTS, openJobsHarness } from "./harness.js";

test(
  "plan:UI6-status job.setSection Status and Next change their line of the Summary and keep the rest",
  OPTS,
  async (t) => {
    const h = await openJobsHarness(t);
    await h.put(
      "jobs/node22/job.md",
      cardText({ status: "active", title: "Node 22", rank: "a1" }).replace(
        "## Summary\n\n",
        "## Summary\n\nMove the build to Node 22.\n\n",
      ),
    );
    await h.ok("job.setSection", {
      id: "node22",
      section: "Status",
      text: "Runner image requested",
    });
    await h.ok("job.setSection", {
      id: "node22",
      section: "Next",
      text: "Switch CI to the new image",
    });
    await h.ok("job.setSection", {
      id: "node22",
      section: "Status",
      text: "Image ready",
    });
    const shown = await h.ok("job.show", { id: "node22" });
    assert.equal(
      shown.sections.Summary,
      "Move the build to Node 22.\nStatus: Image ready\nNext: Switch CI to the new image",
    );
    const board = await h.ok("board.show", {});
    const cards = board.columns.flatMap((/** @type {any} */ c) => c.cards);
    const card = cards.find((/** @type {any} */ c) => c.id === "job:node22");
    assert.equal(card.status_line, "Image ready");
    assert.equal(card.next_line, "Switch CI to the new image");

    await h.ok("job.setSection", { id: "node22", section: "Next", text: "" });
    const after = await h.ok("job.show", { id: "node22" });
    assert.equal(
      after.sections.Summary,
      "Move the build to Node 22.\nStatus: Image ready",
    );
    for (const bad of [
      { section: "Status", text: "a\nb" },
      { section: "Next", text: "x", mode: "append" },
    ]) {
      const res = await h.call("job.setSection", { id: "node22", ...bad });
      assert.equal(res.ok, false);
      assert.equal(res.error.code, "invalid");
    }
  },
);
