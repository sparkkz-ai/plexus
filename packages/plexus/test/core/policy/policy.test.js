// OB-2a: `policy.show` and `policy.set` (api `commands/policy.md`, data
// `config.md` section 2).

import assert from "node:assert/strict";
import test from "node:test";
import { OPTS, openOutboxHarness } from "../outbox/harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

const GITHUB_DIRECT = {
  projects: {},
  directable: ["label"],
  direct_default: ["push", "pr.create", "ci.rerun"],
};

const DEFAULT_SLACK = {
  outlet: "slack",
  mode: "ask",
  actions: {},
  projects: {},
  directable: [],
  direct_default: [],
  chat_approval: false,
  auto_when: [],
};

test("plan:OB-2a-7 policy.show", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = {
    mode: "ask",
    actions: { comment: "auto" },
    chat_approval: true,
  };
  const github = {
    outlet: "github",
    mode: "ask",
    actions: { comment: "auto" },
    ...GITHUB_DIRECT,
    chat_approval: true,
    auto_when: [],
  };
  const all = await h.ok("policy.show", {}, "agent");
  assert.deepEqual(all, { outlets: [github, DEFAULT_SLACK] });
  const one = await h.ok("policy.show", { outlet: "github" }, "agent");
  assert.deepEqual(one.outlets, [github]);
  refused(await h.call("policy.show", { outlet: "jira" }), "not_found");
});

test("plan:OB-2a-8 policy.set writes plexus.yaml", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  await h.w.put(
    "plexus.yaml",
    "# My folder.\ngit_commits: true\n",
    h.w.configDir,
  );
  const seq = h.lastSeq();
  const res = await h.ok("policy.set", {
    outlet: "github",
    mode: "ask",
    actions: { label: "auto" },
  });
  const github = {
    outlet: "github",
    mode: "ask",
    actions: { label: "auto" },
    ...GITHUB_DIRECT,
    chat_approval: false,
    auto_when: [],
  };
  assert.deepEqual(res, { outlets: [github, DEFAULT_SLACK] });
  const text = String(await h.w.read("plexus.yaml", h.w.configDir));
  assert.match(text, /^# My folder\.\n/);
  assert.match(text, /git_commits: true/);
  assert.match(text, /send_policy:\n {2}github:\n/);
  assert.deepEqual(await h.ok("policy.show", { outlet: "github" }), {
    outlets: [github],
  });
  const ev = h.events(seq).filter((e) => e.type === "policy.changed");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor, "user");
  assert.deepEqual(ev[0].data, {
    outlet: "github",
    before: { ...DEFAULT_SLACK, ...GITHUB_DIRECT, outlet: "github" },
    after: github,
  });
  await h.w.fire();
  assert.equal(await h.w.status(h.w.configDir), "");
  assert.match((await h.w.subjects(h.w.configDir))[0], /^plexus: policy\.set/);

  // The outbox reads the new policy.
  const a = await h.draft({ action: "label", content: { labels: ["bug"] } });
  const s = await h.ok("outbox.submit", { id: a.id });
  assert.equal(s.policy, "auto");
  assert.equal(s.state, "sent");

  // null removes an override; other keys stay.
  const r2 = await h.ok("policy.set", {
    outlet: "github",
    actions: { label: null },
    chat_approval: true,
  });
  assert.deepEqual(r2.outlets[0], {
    ...github,
    actions: {},
    chat_approval: true,
  });
});

test("plan:OB-2a-9 policy.set refusals", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  await h.ok("policy.set", { outlet: "github", mode: "ask" });
  const file = await h.w.read("plexus.yaml", h.w.configDir);
  const seq = h.lastSeq();
  refused(await h.call("policy.set", {}), "usage");
  refused(await h.call("policy.set", { mode: "ask" }), "usage");
  refused(
    await h.call("policy.set", { outlet: "jira", mode: "ask" }),
    "not_found",
  );
  refused(
    await h.call("policy.set", {
      outlet: "github",
      actions: { merge: "auto" },
    }),
    "invalid",
  );
  refused(
    await h.call("policy.set", { outlet: "slack", mode: "review" }),
    "usage",
  );
  refused(
    await h.call("policy.set", { outlet: "github", mode: "ask" }, "agent"),
    "forbidden",
  );
  assert.equal(await h.w.read("plexus.yaml", h.w.configDir), file);
  assert.equal(h.lastSeq(), seq);
});

test(
  "plan:NO-REVIEWER-4 policy.set writes to a file with reviewer mode and cleans the keys of the outlet it changes",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    await h.w.put(
      "plexus.yaml",
      [
        "# My folder.",
        "send_policy:",
        "  github:",
        "    mode: auto",
        "    actions: {comment: review, label: auto}",
        "    reviewer: code",
        "  slack: {mode: review, reviewer: code}",
        "reviewers:",
        "  code: {skill: review-outward}",
        "",
      ].join("\n"),
      h.w.configDir,
    );
    const res = await h.ok("policy.set", {
      outlet: "github",
      chat_approval: true,
    });
    assert.deepEqual(res.outlets[0], {
      outlet: "github",
      mode: "auto",
      // Set to ask, not removed: removed it would inherit auto.
      actions: { comment: "ask", label: "auto" },
      ...GITHUB_DIRECT,
      chat_approval: true,
      auto_when: [],
    });
    assert.equal(res.outlets[1].mode, "ask");
    const text = String(await h.w.read("plexus.yaml", h.w.configDir));
    assert.match(text, /^# My folder\.\n/);
    assert.match(text, /comment: ask, label: auto/);
    assert.equal(
      text.match(/reviewer: code/g)?.length,
      1,
      "slack's, untouched",
    );
    assert.match(text, /slack: \{ ?mode: review/);

    const slack = await h.ok("policy.set", { outlet: "slack", mode: "auto" });
    assert.equal(slack.outlets[1].mode, "auto");
    const after = String(await h.w.read("plexus.yaml", h.w.configDir));
    assert.doesNotMatch(after, /reviewer: code/);
  },
);

/** @param {any} h @param {string} [job] */
async function submitLabel(h, job) {
  const a = await h.draft({
    action: "label",
    content: { labels: ["bug"] },
    ...(job ? { job } : {}),
  });
  return h.ok("outbox.submit", { id: a.id });
}

test(
  "iter:DIRECT-WORK-7 a project's modes apply to its own jobs, and direct sends a submitted action",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    await h.ok("job.create", {
      id: "apollo",
      title: "Apollo",
      type: "project",
    });
    await h.ok("job.create", { id: "task", title: "Task", project: "apollo" });
    await h.ok("job.create", { id: "other", title: "Other" });
    const res = await h.ok("policy.set", {
      outlet: "github",
      project: "apollo",
      actions: { label: "direct" },
    });
    assert.deepEqual(res.outlets[0].projects, { apollo: { label: "direct" } });
    assert.equal((await submitLabel(h, "other")).state, "submitted");
    assert.equal((await submitLabel(h)).state, "submitted");
    for (const job of ["task", "apollo"]) {
      const s = await submitLabel(h, job);
      assert.equal(s.state, "sent");
      assert.equal(s.policy, "auto");
    }
    // Removing the last override removes the project's entry.
    const gone = await h.ok("policy.set", {
      outlet: "github",
      project: "apollo",
      actions: { label: null },
    });
    assert.deepEqual(gone.outlets[0].projects, {});
    const text = String(await h.w.read("plexus.yaml", h.w.configDir));
    assert.doesNotMatch(text, /projects/);
  },
);

test(
  "iter:DIRECT-WORK-8 deny refuses a draft and the submit of an earlier one",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    const a = await h.draft();
    await h.ok("policy.set", {
      outlet: "github",
      actions: { comment: "deny" },
    });
    refused(await h.call("outbox.submit", { id: a.id }), "forbidden");
    refused(
      await h.call("outbox.draft", {
        integration: "github",
        action: "comment",
        target: { repo: "example-org/app", number: 412 },
        content: "x",
        summary: "x",
      }),
      "forbidden",
    );
    assert.equal(h.plugins.count("actions.send"), 0);
  },
);

test(
  "iter:DIRECT-WORK-9 policy.set refuses direct for other actions and outlets, and a project that is none",
  OPTS,
  async (t) => {
    const h = await openOutboxHarness(t);
    await h.ok("job.create", { id: "plain", title: "Plain" });
    const set = (/** @type {any} */ args) =>
      h.call("policy.set", { outlet: "github", ...args });
    refused(await set({ actions: { comment: "direct" } }), "invalid");
    refused(await set({ mode: "direct" }), "usage");
    refused(
      await set({ project: "plain", actions: { label: "auto" } }),
      "not_found",
    );
    refused(
      await set({ project: "none", actions: { label: "auto" } }),
      "not_found",
    );
    refused(await set({ project: "plain", mode: "auto" }), "usage");
  },
);
