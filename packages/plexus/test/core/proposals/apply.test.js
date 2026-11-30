// LY-3b: config proposals, second part (behaviour `proposals.md`; data
// `documents.md` 13; api `commands/config.md`): `config.applyProposal`,
// `config.rejectProposal` and the `proposals.custom: auto` apply.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { skipOn } from "../../helpers/index.js";
import { OPTS, openProposalsHarness } from "./harness.js";

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

const SKILL =
  "---\nname: rn\ndescription: Release notes\n---\n# rn\n\nWrite release notes.\n";
const FRAGMENT = "---\nroles: [worker]\n---\n## Tone\n\nKeep it short.\n";

/** @param {string} run @param {string} name */
const runDir = (run, name) => `jobs/node22/runs/${run}/work/proposals/${name}`;

/**
 * A worker of node22 in `run`, with helpers for its proposal folders.
 * @param {any} h @param {string} [run]
 */
function worker(h, run = "3") {
  const s = h.session("worker", "node22", run);
  return {
    ...s,
    /** @param {string} name @param {string} rel @param {string | Buffer} content */
    put: (name, rel, content) => h.put(`${runDir(run, name)}/${rel}`, content),
    /** @param {string} name @param {string} [reason] */
    propose: (name, reason = `Add ${name}`) =>
      h.ok("config.propose", { name, reason }, s.token),
  };
}

/** @param {any} h @param {any} p */
const apply = (h, p) =>
  h.call("config.applyProposal", { id: p.id, confirm: p.sha256 });

/** @param {any} h */
async function applyCommits(h) {
  return (await h.configLog()).filter((/** @type {any} */ c) =>
    /config\.(applyProposal|propose)/.test(c.subject),
  );
}

test(
  "behaviour:CP-02 the user applies a proposal: the skill is in config, one commit, one CHANGES.md entry, applied, a notice to S",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn", "Add a release-notes skill");
    const res = await apply(h, p);
    assert.equal(res.ok, true, JSON.stringify(res));
    const a = res.result;
    assert.equal(a.state, "applied");
    assert.equal(a.decision.by, "user");
    assert.equal(a.decision.via, "tray");
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), SKILL);
    const commits = await applyCommits(h);
    assert.equal(commits.length, 1);
    assert.equal(a.commit, commits[0].sha);
    assert.equal(a.commit, (await h.configLog())[0].sha);
    assert.match(commits[0].subject, /node22: config\.applyProposal rn/);
    const changed = await h.w.changed(h.w.configDir, a.commit);
    assert.deepEqual(changed.sort(), [
      "custom/CHANGES.md",
      "custom/skills/rn/SKILL.md",
    ]);
    const changes = /** @type {string} */ (
      await h.readConfig("custom/CHANGES.md")
    );
    assert.equal(
      changes,
      "# Changes\n\n- 2027-03-03 skill:rn — Add a release-notes skill\n",
    );
    const [row] = h.proposals();
    assert.equal(row.state, "applied");
    assert.equal(row.commit_id, a.commit);
    const notices = h.notices(`session:${s.id}`);
    assert.equal(notices.length, 1);
    assert.deepEqual(notices[0].data, { proposal: p.id, state: "applied" });
    assert.equal(notices[0].job, "node22");
    assert.equal(notices[0].run, "3");
    const ev = h.events().filter((e) => e.type === "proposal.state");
    assert.deepEqual(
      ev.map((e) => [e.data.from, e.data.to]),
      [
        [null, "proposed"],
        ["proposed", "applied"],
      ],
    );
    const board = await h.ok("board.show", {});
    assert.equal(
      board.needs_you.some((/** @type {any} */ i) => i.kind === "proposal"),
      false,
    );
  },
);

test(
  "behaviour:CP-03 S edits the proposed file, then the user applies: conflict with details.paths, still proposed",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    await s.put("rn", "custom/skills/rn/SKILL.md", `${SKILL}More.\n`);
    const res = await apply(h, p);
    refused(res, "conflict");
    assert.deepEqual(res.error.details.paths, ["custom/skills/rn/SKILL.md"]);
    assert.equal(h.proposals()[0].state, "proposed");
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), null);
    assert.equal((await applyCommits(h)).length, 0);
  },
);

test(
  "behaviour:CP-04 the user edits the replaced config file, then applies: conflict with details.paths",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await h.putConfig("config/profile.md", "# Me\n");
    await s.put("prof", "config/profile.md", "# Me\n\nI write Go.\n");
    const p = await s.propose("prof");
    await h.putConfig("config/profile.md", "# Me, edited\n");
    const res = await apply(h, p);
    refused(res, "conflict");
    assert.deepEqual(res.error.details.paths, ["config/profile.md"]);
    assert.equal(await h.readConfig("config/profile.md"), "# Me, edited\n");
    assert.equal(h.proposals()[0].state, "proposed");
  },
);

test(
  "behaviour:CP-05 an apply with a stale confirm is conflict with details.current",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    const res = await h.call("config.applyProposal", {
      id: p.id,
      confirm: "a".repeat(64),
    });
    refused(res, "conflict");
    assert.equal(res.error.details.current, p.sha256);
    assert.equal(h.proposals()[0].state, "proposed");
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), null);
  },
);

test(
  "behaviour:CP-08 proposals.custom auto and one fragment: config.propose returns applied, decision by policy via auto, a commit id",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    h.plexus.proposals.custom = "auto";
    const s = worker(h);
    await s.put("tone", "custom/fragments/tone.md", FRAGMENT);
    const p = await s.propose("tone", "Keep replies short");
    assert.equal(p.state, "applied");
    assert.equal(p.tier, "custom");
    assert.equal(p.decision.by, "policy");
    assert.equal(p.decision.via, "auto");
    assert.equal(p.commit, (await h.configLog())[0].sha);
    assert.equal(await h.readConfig("custom/fragments/tone.md"), FRAGMENT);
    assert.equal(
      await h.readConfig("custom/CHANGES.md"),
      "# Changes\n\n- 2027-03-03 fragment:tone — Keep replies short\n",
    );
    assert.equal(h.proposals()[0].commit_id, p.commit);
    assert.equal(h.notices(`session:${s.id}`).length, 1);
  },
);

test(
  "behaviour:CP-10 config.rejectProposal with a note: rejected, and S's box has a notice with the note",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    const r = await h.ok("config.rejectProposal", {
      id: p.id,
      note: "Keep it under 40 lines.",
    });
    assert.equal(r.state, "rejected");
    assert.equal(r.decision.by, "user");
    assert.equal(r.decision.note, "Keep it under 40 lines.");
    assert.equal(r.commit, null);
    const notices = h.notices(`session:${s.id}`);
    assert.equal(notices.length, 1);
    assert.deepEqual(notices[0].data, {
      proposal: p.id,
      state: "rejected",
      note: "Keep it under 40 lines.",
    });
    assert.equal(notices[0].job, "node22");
    assert.equal(notices[0].run, "3");
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), null);
    const ev = h.events().filter((e) => e.type === "proposal.state");
    assert.deepEqual(ev.at(-1).data, {
      proposal_id: p.id,
      name: "rn",
      from: "proposed",
      to: "rejected",
      tier: "custom",
      reason: "Add rn",
    });
  },
);

test(
  "behaviour:CP-12 session S calling config.applyProposal or config.rejectProposal is refused forbidden",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    refused(
      await h.call(
        "config.applyProposal",
        { id: p.id, confirm: p.sha256 },
        s.token,
      ),
      "forbidden",
    );
    refused(
      await h.call("config.rejectProposal", { id: p.id, note: "no" }, s.token),
      "forbidden",
    );
    assert.equal(h.proposals()[0].state, "proposed");
  },
);

test(
  "api:CP2 S changes the file after proposing: apply is conflict with details.paths; S proposes again under a new name",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    await s.put("rn", "custom/skills/rn/SKILL.md", `${SKILL}Also.\n`);
    const res = await apply(h, p);
    refused(res, "conflict");
    assert.deepEqual(res.error.details.paths, ["custom/skills/rn/SKILL.md"]);
    await s.put("rn-2", "custom/skills/rn/SKILL.md", `${SKILL}Also.\n`);
    const p2 = await s.propose("rn-2");
    const done = await apply(h, p2);
    assert.equal(done.ok, true, JSON.stringify(done));
    assert.equal(
      await h.readConfig("custom/skills/rn/SKILL.md"),
      `${SKILL}Also.\n`,
    );
  },
);

test(
  "api:CP3 the user applies with a stale confirm: 409 with details.current",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    const res = await h.call("config.applyProposal", {
      id: p.id,
      confirm: "0".repeat(64),
    });
    refused(res, "conflict");
    assert.equal(res.error.details.current, p.sha256);
  },
);

test(
  "api:CP5 proposals.custom auto and one custom skill: applied on return, decision.by policy, via auto, commit set",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    h.plexus.proposals.custom = "auto";
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    assert.equal(p.state, "applied");
    assert.equal(p.decision.by, "policy");
    assert.equal(p.decision.via, "auto");
    assert.match(p.commit, /^[0-9a-f]{40}$/);
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), SKILL);
    assert.equal((await applyCommits(h)).length, 1);
  },
);

test(
  "api:CP7 config.rejectProposal with a note: rejected, a notice with the note, proposing the same name again is conflict",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    const r = await h.ok("config.rejectProposal", { id: p.id, note: "No." });
    assert.equal(r.state, "rejected");
    const [n] = h.notices(`session:${s.id}`);
    assert.equal(n.data.note, "No.");
    refused(
      await h.call("config.propose", { name: "rn", reason: "Again" }, s.token),
      "conflict",
    );
  },
);

test(
  "api:CP8 session S calling config.applyProposal gets 403",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    refused(
      await h.call(
        "config.applyProposal",
        { id: p.id, confirm: p.sha256 },
        s.token,
      ),
      "forbidden",
    );
  },
);

test(
  "api:CP9 the config file a proposal replaces changes before apply: conflict with details.paths",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await h.putConfig("custom/fragments/tone.md", FRAGMENT);
    await s.put("tone", "custom/fragments/tone.md", `${FRAGMENT}More.\n`);
    const p = await s.propose("tone");
    await fs.rm(path.join(h.w.configDir, "custom", "fragments", "tone.md"));
    const res = await apply(h, p);
    refused(res, "conflict");
    assert.deepEqual(res.error.details.paths, ["custom/fragments/tone.md"]);
  },
);

test(
  "plan:LY-3b-1 a proposed file replaced by a hard link after proposing is not applied",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    const file = await s.put("prof", "config/profile.md", "# Me\n");
    const p = await s.propose("prof");
    // Same content, so the hash still matches: only the link count differs.
    const other = await h.put("jobs/node22/notes/copy.md", "# Me\n");
    await fs.rm(file);
    await fs.link(other, file);
    const res = await apply(h, p);
    refused(res, "conflict");
    assert.deepEqual(res.error.details.paths, ["config/profile.md"]);
    assert.equal(await h.readConfig("config/profile.md"), null);
  },
);

skipOn(
  "win32",
  "plan:LY-3b-2 a proposed file swapped for a symbolic link with the same content is not applied",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    const file = await s.put("prof", "config/profile.md", "# Me\n");
    const p = await s.propose("prof");
    const target = await h.put("jobs/node22/notes/same.md", "# Me\n");
    await fs.rm(file);
    await fs.symlink(target, file);
    const res = await apply(h, p);
    refused(res, "conflict");
    assert.deepEqual(res.error.details.paths, ["config/profile.md"]);
    assert.equal(await h.readConfig("config/profile.md"), null);
  },
);

test(
  "plan:LY-3b-3 an unknown id is not_found; a decided proposal cannot be applied or rejected again",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    refused(
      await h.call("config.applyProposal", {
        id: "01JQ9D2KXM4N8P1R6T0V3W5Y7Z",
        confirm: "0".repeat(64),
      }),
      "not_found",
    );
    refused(
      await h.call("config.rejectProposal", {
        id: "01JQ9D2KXM4N8P1R6T0V3W5Y7Z",
        note: "x",
      }),
      "not_found",
    );
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    await h.ok("config.rejectProposal", { id: p.id, note: "No." });
    refused(await apply(h, p), "conflict");
    refused(
      await h.call("config.rejectProposal", { id: p.id, note: "Again" }),
      "conflict",
    );
    await s.put("tone", "custom/fragments/tone.md", FRAGMENT);
    const q = await s.propose("tone");
    assert.equal((await apply(h, q)).ok, true);
    refused(await apply(h, q), "conflict");
    assert.equal(h.notices(`session:${s.id}`).length, 2);
  },
);

test(
  "plan:LY-3b-4 auto applies only a proposal from the proposing session's own run",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    h.plexus.proposals.custom = "auto";
    const s = worker(h, "3");
    await h.put(`${runDir("4", "rn")}/custom/skills/rn/SKILL.md`, SKILL);
    const p = await h.ok(
      "config.propose",
      { name: "rn", reason: "Add rn", run: "4" },
      s.token,
    );
    assert.equal(p.state, "proposed");
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), null);
  },
);

test(
  "plan:LY-3b-5 a proposal of several files: one stale file applies none; otherwise CHANGES.md has entries for custom files only and config.changed names the keys",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await h.putConfig("config/settings.yaml", "timezone: UTC\n");
    await s.put("two", "config/settings.yaml", "timezone: Europe/London\n");
    await s.put("two", "custom/fragments/tone.md", FRAGMENT);
    await s.put("two", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("two", "Two changes");
    await h.putConfig("config/settings.yaml", "timezone: Asia/Tokyo\n");
    const stale = await apply(h, p);
    refused(stale, "conflict");
    assert.deepEqual(stale.error.details.paths, ["config/settings.yaml"]);
    assert.equal(await h.readConfig("custom/fragments/tone.md"), null);
    assert.equal(await h.readConfig("custom/CHANGES.md"), null);

    await h.putConfig("config/settings.yaml", "timezone: UTC\n");
    const res = await apply(h, p);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(
      await h.readConfig("config/settings.yaml"),
      "timezone: Europe/London\n",
    );
    assert.equal(
      await h.readConfig("custom/CHANGES.md"),
      [
        "# Changes",
        "",
        "- 2027-03-03 fragment:tone — Two changes",
        "- 2027-03-03 skill:rn — Two changes",
        "",
      ].join("\n"),
    );
    const changed = h.events().filter((e) => e.type === "config.changed");
    assert.deepEqual(
      changed.map((e) => e.data),
      [{ file: "config/settings.yaml", keys: ["timezone"] }],
    );
    assert.equal((await applyCommits(h)).length, 1);
  },
);

test(
  "plan:LY-3b-6 when the proposing session has ended, the notice goes to role:orchestrator",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    const s = worker(h);
    await s.put("rn", "custom/skills/rn/SKILL.md", SKILL);
    const p = await s.propose("rn");
    h.w.state.db
      .prepare(
        "UPDATE sessions SET state = 'ended', ended_at = last_seen_at WHERE id = ?",
      )
      .run(s.id);
    await h.ok("config.rejectProposal", { id: p.id, note: "Late." });
    assert.equal(h.notices(`session:${s.id}`).length, 0);
    const [n] = h.notices("role:orchestrator");
    assert.equal(n.data.note, "Late.");
    assert.equal(n.job, "node22");
    assert.equal(n.run, "3");
  },
);

test(
  "plan:LY-3b-7 an applied plexus.yaml takes its send_policy and reviewers into the running server at once; plugins and packages wait for a restart",
  OPTS,
  async (t) => {
    const h = await openProposalsHarness(t);
    Object.assign(h.plexus, {
      plugins: ["host-fake", "runtime-fake"],
      packages: [],
      send_policy: { github: { mode: "auto", actions: {} } },
      reviewers: {},
    });
    const before = [
      "format_version: 1",
      "migrations: []",
      "host: fake",
      "runtime: fake",
      "plugins: [host-fake, runtime-fake]",
      "send_policy:",
      "  github: {mode: auto}",
      "proposals:",
      "  custom: ask",
      "",
    ].join("\n");
    await h.putConfig("plexus.yaml", before);
    const after = before
      .replace(
        "plugins: [host-fake, runtime-fake]",
        "plugins: [host-fake, runtime-fake, integration-github]",
      )
      .replace("  github: {mode: auto}", "  github: {mode: ask}")
      .replace(
        "proposals:",
        "reviewers:\n  code-reviewer: {skill: review-outward, tier: deep}\nproposals:",
      );
    const s = worker(h);
    await s.put("policy", "plexus.yaml", after);
    const p = await s.propose("policy");
    assert.equal(p.tier, "protected");
    const res = await apply(h, p);
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(h.plexus.send_policy.github.mode, "ask");
    assert.equal(h.plexus.reviewers["code-reviewer"].skill, "review-outward");
    assert.deepEqual(h.plexus.plugins, ["host-fake", "runtime-fake"]);
    assert.deepEqual(h.plexus.packages, []);
  },
);
