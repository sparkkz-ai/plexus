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

const DEFAULT_SLACK = {
  outlet: "slack",
  mode: "ask",
  actions: {},
  reviewer: null,
  chat_approval: false,
  auto_when: [],
};

test("plan:OB-2a-7 policy.show", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  h.plexus.send_policy.github = {
    mode: "ask",
    actions: { comment: "review" },
    reviewer: "code",
    chat_approval: true,
  };
  h.plexus.reviewers.code = { skill: "review-outward", tier: "deep" };
  const github = {
    outlet: "github",
    mode: "ask",
    actions: { comment: "review" },
    reviewer: "code",
    chat_approval: true,
    auto_when: [],
  };
  const all = await h.ok("policy.show", {}, "agent");
  assert.deepEqual(all, {
    outlets: [github, DEFAULT_SLACK],
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  });
  const one = await h.ok("policy.show", { outlet: "github" }, "reviewer");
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
    mode: "review",
    reviewer: "code",
    actions: { label: "auto" },
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  });
  const github = {
    outlet: "github",
    mode: "review",
    actions: { label: "auto" },
    reviewer: "code",
    chat_approval: false,
    auto_when: [],
  };
  assert.deepEqual(res, {
    outlets: [github, DEFAULT_SLACK],
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  });
  const text = String(await h.w.read("plexus.yaml", h.w.configDir));
  assert.match(text, /^# My folder\.\n/);
  assert.match(text, /git_commits: true/);
  assert.match(text, /send_policy:\n {2}github:\n/);
  assert.match(text, /reviewers:\n {2}code:\n/);
  assert.deepEqual(await h.ok("policy.show", { outlet: "github" }), {
    outlets: [github],
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  });
  const ev = h.events(seq).filter((e) => e.type === "policy.changed");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].actor, "user");
  assert.deepEqual(ev[0].data, {
    outlet: "github",
    before: { ...DEFAULT_SLACK, outlet: "github" },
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
  await h.ok("policy.set", {
    outlet: "github",
    reviewer: "code",
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  });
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
    "invalid",
  );
  refused(
    await h.call("policy.set", {
      outlet: "slack",
      mode: "review",
      reviewer: "ghost",
    }),
    "invalid",
  );
  refused(
    await h.call("policy.set", {
      reviewers: { other: { skill: "missing-skill", tier: "default" } },
    }),
    "invalid",
  );
  const res = await h.call("policy.set", { reviewers: { code: null } });
  refused(res, "conflict");
  assert.deepEqual(res.error.details.outlets, ["github"]);
  refused(
    await h.call("policy.set", { outlet: "github", mode: "ask" }, "agent"),
    "forbidden",
  );
  assert.equal(await h.w.read("plexus.yaml", h.w.configDir), file);
  assert.equal(h.lastSeq(), seq);
  assert.equal(h.plexus.reviewers.code.skill, "review-outward");

  // Removing the reviewer from the outlet in the same call is allowed.
  const ok = await h.ok("policy.set", {
    outlet: "github",
    reviewer: null,
    reviewers: { code: null },
  });
  assert.deepEqual(ok.reviewers, {});
  assert.equal(ok.outlets[0].reviewer, null);
});

test("plan:OB-2a-10 policy.set of reviewers alone", OPTS, async (t) => {
  const h = await openOutboxHarness(t);
  const seq = h.lastSeq();
  const res = await h.ok("policy.set", {
    reviewers: { code: { skill: "review-outward", tier: "deep" } },
  });
  assert.deepEqual(res.reviewers, {
    code: { skill: "review-outward", tier: "deep" },
  });
  const ev = h.events(seq).filter((e) => e.type === "policy.changed");
  assert.equal(ev.length, 1);
  assert.deepEqual(ev[0].data, {
    outlet: null,
    before: { reviewers: {} },
    after: { reviewers: { code: { skill: "review-outward", tier: "deep" } } },
  });
  assert.equal(h.plexus.reviewers.code.tier, "deep");
});
