// Editing a copy of the config folder (`config.edit`), proposing the result
// with deletes, and saving a file from Settings (`config.saveFile`).

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { restartReasons } from "../../../src/core/proposals/edit-copy.ts";
import { configEffects } from "../../../src/core/proposals/effects.ts";
import { OPTS, openProposalsHarness } from "./harness.js";

const PLEXUS = [
  "# my notes",
  "format_version: 1",
  "migrations: []",
  "host: fake",
  "runtime: fake",
  "plugins: [host-fake, runtime-fake]",
  "",
].join("\n");
const skill = (/** @type {string} */ text) =>
  `---\nname: rn\ndescription: Release notes\n---\n# rn\n\n${text}\n`;
const FRAGMENT = "---\nroles: [worker]\n---\nUse short titles.\n";

/** @param {import("node:test").TestContext} t */
async function open(t) {
  const h = await openProposalsHarness(t);
  await h.putConfig("plexus.yaml", PLEXUS);
  await h.putConfig("custom/skills/rn/SKILL.md", skill("Write them."));
  await h.putConfig("custom/fragments/titles.md", FRAGMENT);
  await h.putConfig("config/local.yaml", "server:\n  port: 7431\n");
  await h.w.gitOut(h.w.configDir, ["add", "custom", "plexus.yaml"]);
  await h.w.gitOut(h.w.configDir, [
    ...["-c", "user.name=t", "-c", "user.email=t@example.com"],
    ...["commit", "-q", "-m", "start"],
  ]);
  const s = h.session("worker", "node22", "3");
  const edit = (/** @type {string} */ name) =>
    h.ok("config.edit", { name }, s.token);
  const propose = (/** @type {string} */ name) =>
    h.call("config.propose", { name, reason: `Do ${name}` }, s.token);
  return { h, s, edit, propose };
}

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

test(
  "iter:CONFIG-EDIT-1 an agent edits a copy: only what it changed is proposed, a removed file is deleted, and the machine's own settings are never copied",
  OPTS,
  async (t) => {
    const { h, edit, propose } = await open(t);
    const copy = await edit("tidy");
    assert.deepEqual(
      copy.files.filter((/** @type {string} */ f) => !f.startsWith("config/")),
      [
        "custom/fragments/titles.md",
        "custom/skills/rn/SKILL.md",
        "plexus.yaml",
      ],
    );
    assert.ok(!copy.files.includes("config/local.yaml"));
    await fs.rm(path.join(copy.folder, "custom/skills/rn/SKILL.md"));
    await fs.writeFile(
      path.join(copy.folder, "plexus.yaml"),
      `${PLEXUS}proposals:\n  custom: auto\n`,
    );
    const res = await propose("tidy");
    assert.equal(res.ok, true, JSON.stringify(res));
    const p = res.result;
    assert.equal(p.tier, "protected");
    assert.deepEqual(
      p.files.map((/** @type {any} */ f) => [f.path, f.change]),
      [
        ["custom/skills/rn/SKILL.md", "delete"],
        ["plexus.yaml", "modify"],
      ],
    );
    assert.match(p.files[0].diff, /^\+\+\+ \/dev\/null$/m);
    assert.match(p.files[0].diff, /^-Write them\.$/m);

    const done = await h.ok("config.applyProposal", {
      id: p.id,
      confirm: p.sha256,
    });
    assert.equal(done.state, "applied");
    assert.deepEqual(done.restart, []);
    assert.equal(await h.readConfig("custom/skills/rn/SKILL.md"), null);
    assert.equal(h.plexus.proposals.custom, "auto");
    assert.match(
      await h.readConfig("custom/CHANGES.md"),
      /skill:rn \(deleted\) — Do tidy/,
    );
    const shown = await h.w.gitOut(h.w.configDir, [
      "show",
      "--name-status",
      "--format=",
      done.commit,
    ]);
    assert.match(shown, /D\tcustom\/skills\/rn\/SKILL\.md/);
  },
);

test(
  "iter:CONFIG-EDIT-2 a file that moved on since the copy is refused if the agent changed or removed it, and left alone if not",
  OPTS,
  async (t) => {
    const { h, edit, propose } = await open(t);
    const a = await edit("one");
    await h.putConfig("custom/skills/rn/SKILL.md", skill("Changed by hand."));
    await fs.writeFile(
      path.join(a.folder, "custom/fragments/titles.md"),
      FRAGMENT.replace("short", "clear"),
    );
    const ok = await propose("one");
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.deepEqual(
      ok.result.files.map((/** @type {any} */ f) => f.path),
      ["custom/fragments/titles.md"],
    );

    const b = await edit("two");
    await h.putConfig("custom/skills/rn/SKILL.md", skill("Again by hand."));
    await fs.rm(path.join(b.folder, "custom/skills/rn/SKILL.md"));
    const res = await propose("two");
    refused(res, "invalid");
    assert.equal(res.error.details.errors[0].rule, "changed since");
  },
);

test(
  "iter:CONFIG-EDIT-3 a delete is not applied once the config file changes after the proposal",
  OPTS,
  async (t) => {
    const { h, edit, propose } = await open(t);
    const copy = await edit("drop");
    await fs.rm(path.join(copy.folder, "custom/fragments/titles.md"));
    const p = (await propose("drop")).result;
    await h.putConfig("custom/fragments/titles.md", `${FRAGMENT}More.\n`);
    const res = await h.call("config.applyProposal", {
      id: p.id,
      confirm: p.sha256,
    });
    refused(res, "conflict");
    assert.match(await h.readConfig("custom/fragments/titles.md"), /More/);
  },
);

test(
  "iter:CONFIG-EDIT-4 an unchanged copy, a deleted plexus.yaml, a changed migration list and a folder in use are refused",
  OPTS,
  async (t) => {
    const { h, s, edit, propose } = await open(t);
    const copy = await edit("bad");
    const same = await propose("bad");
    refused(same, "invalid");
    assert.equal(same.error.details.errors[0].rule, "empty");
    refused(await h.call("config.edit", { name: "bad" }, s.token), "conflict");
    const file = path.join(copy.folder, "plexus.yaml");
    await fs.writeFile(file, PLEXUS.replace("[]", "[0001-first]"));
    const own = await propose("bad");
    refused(own, "invalid");
    assert.match(own.error.details.errors[0].message, /migrations/);
    await fs.rm(file);
    const gone = await propose("bad");
    refused(gone, "invalid");
    assert.match(gone.error.details.errors[0].message, /cannot be deleted/);
    refused(await h.call("config.edit", { name: "mine" }), "forbidden");
  },
);

test(
  "iter:CONFIG-EDIT-5 the user saves, adds and deletes a config file; a stale one is a conflict and an invalid one is refused",
  OPTS,
  async (t) => {
    const { h, s } = await open(t);
    const all = await h.ok("config.files", {});
    assert.ok(all.files.every((/** @type {any} */ f) => !("text" in f)));
    const [file] = (await h.ok("config.files", { path: "plexus.yaml" })).files;
    assert.equal(file.text, PLEXUS);
    const text = `${PLEXUS}retention:\n  logs_days: 7\n`;
    const save = (/** @type {Record<string, unknown>} */ args) =>
      h.call("config.saveFile", args);
    const dry = await save({
      path: "plexus.yaml",
      text,
      base_sha256: file.sha256,
      dry_run: true,
    });
    assert.deepEqual(dry.result.effects, [
      { text: "retention.logs_days changes from 90 to 7.", loosens: false },
    ]);
    assert.equal(await h.readConfig("plexus.yaml"), PLEXUS);
    const saved = await save({
      path: "plexus.yaml",
      text,
      base_sha256: file.sha256,
    });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.deepEqual(saved.result.restart, []);
    assert.equal(await h.readConfig("plexus.yaml"), text);
    assert.equal(h.plexus.retention.logs_days, 7);
    refused(
      await save({
        path: "plexus.yaml",
        text: PLEXUS,
        base_sha256: file.sha256,
      }),
      "conflict",
    );
    refused(
      await save({
        path: "plexus.yaml",
        text: `${text}nonsense: 1\n`,
        base_sha256: saved.result.sha256,
      }),
      "invalid",
    );
    for (const p of ["config/local.yaml", "../outside.md", "custom/ui/x.js"]) {
      refused(await save({ path: p, text: "a: 1\n" }), "invalid");
    }
    const added = await save({
      path: "custom/fragments/new.md",
      text: FRAGMENT,
    });
    assert.deepEqual(added.result.restart, ["instructions and job types"]);
    await h.ok("config.saveFile", {
      path: "custom/fragments/new.md",
      text: null,
      base_sha256: added.result.sha256,
    });
    assert.equal(await h.readConfig("custom/fragments/new.md"), null);
    refused(
      await h.call(
        "config.saveFile",
        { path: "config/profile.md", text: "x" },
        s.token,
      ),
      "forbidden",
    );
  },
);

test("iter:CONFIG-EDIT-6 restartReasons names what a running server does not pick up", () => {
  assert.deepEqual(
    restartReasons([
      { path: "plexus.yaml", keys: ["send_policy", "plugins"] },
      { path: "config/settings.yaml", keys: ["board"] },
      { path: "custom/skills/rn/SKILL.md", keys: [] },
    ]),
    ["the enabled plugins"],
  );
});

test("iter:CONFIG-FILES-1 configEffects says what a plexus.yaml change does, the loosening ones first", () => {
  const before = `${PLEXUS}send_policy:
  github:
    mode: ask
    actions: { pr.comment: auto }
agent_mcp:
  worker:
    glean: { access: read }
`;
  const after = `${PLEXUS.replace("runtime-fake]", "runtime-fake, x]")}send_policy:
  github:
    mode: ask
    actions: { pr.merge: auto, push: deny }
    auto_when: [{ name: own, action: issue.comment }]
retention: { logs_days: 5 }
`;
  assert.deepEqual(
    configEffects([
      { path: "custom/skills/rn/SKILL.md", before: "a", after: null },
      { path: "plexus.yaml", before, after },
    ]).map((e) => `${e.loosens ? "!" : " "} ${e.text}`),
    [
      "! GitHub pr.merge actions will be sent without asking you (now: sent only after you approve them).",
      '! GitHub issue.comment actions that match the rule "own" will be sent without asking you.',
      "! The plugin x is turned on.",
      "  Deletes the skill rn.",
      "  GitHub pr.comment actions will be sent only after you approve them (now: sent without asking you).",
      "  GitHub push actions will be refused (now: done by agents themselves, without asking you).",
      "  Workers can no longer use the glean MCP server.",
      "  retention.logs_days changes from 90 to 5.",
    ],
  );
  assert.deepEqual(
    configEffects([
      {
        path: "config/settings.yaml",
        before: null,
        after:
          "plugins:\n  integration-github:\n    allow_default_branch_push: true\n",
      },
    ]).map((e) => e.loosens),
    [true],
  );
});

test(
  "iter:APPROVALS-1 the user edits a waiting proposal: it is checked again, its hash changes, and the edited text is applied",
  OPTS,
  async (t) => {
    const { h, edit, propose } = await open(t);
    const copy = await edit("titles");
    const rel = "custom/fragments/titles.md";
    await fs.writeFile(
      path.join(copy.folder, rel),
      FRAGMENT.replace("short", "clear"),
    );
    await fs.rm(path.join(copy.folder, "custom/skills/rn/SKILL.md"));
    const p = (await propose("titles")).result;
    const read = (await h.ok("config.listProposals", { id: p.id })).items[0];
    assert.match(read.files[0].text, /clear titles/);
    assert.deepEqual(read.restart, ["instructions and job types"]);
    const args = { id: p.id, confirm: p.sha256, path: rel };
    refused(
      await h.call("config.editProposal", { ...args, text: "---\nroles: 7\n" }),
      "invalid",
    );
    const text = FRAGMENT.replace("short", "very short");
    const next = await h.ok("config.editProposal", { ...args, text });
    assert.notEqual(next.sha256, p.sha256);
    assert.deepEqual(
      next.files.map((/** @type {any} */ f) => [f.path, f.change]),
      [
        [rel, "modify"],
        ["custom/skills/rn/SKILL.md", "delete"],
      ],
    );
    refused(
      await h.call("config.editProposal", { ...args, text: FRAGMENT }),
      "conflict",
    );
    refused(
      await h.call("config.applyProposal", { id: p.id, confirm: p.sha256 }),
      "conflict",
    );
    await h.ok("config.applyProposal", { id: p.id, confirm: next.sha256 });
    assert.equal(await h.readConfig(rel), text);
  },
);

test(
  "iter:OVERRIDES-10 the user is told when the built-in version of their file changes, and keeps theirs by saving it unchanged",
  OPTS,
  async (t) => {
    const { h, s, edit, propose } = await open(t);
    const at = "custom/roles/worker.md";
    const builtIn = await fs.readFile(
      new URL("../../../content/roles/worker.md", import.meta.url),
      "utf8",
    );
    const mine = `${builtIn}\nBe brief.\n`;
    const show = async () =>
      (await h.ok("config.files", { path: at })).files[0];
    const listed = async () =>
      (await h.ok("config.files", {})).files
        .filter((/** @type {any} */ f) => f.built_in_changed)
        .map((/** @type {any} */ f) => f.path);
    /** As after an update of Plexus. */
    const builtInChanges = () => {
      const row = h.w.state.db
        .prepare("SELECT value FROM meta WHERE key = 'override_bases'")
        .get();
      const seen = JSON.parse(row.value);
      seen[at].base = "0".repeat(64);
      h.w.state.db
        .prepare("UPDATE meta SET value = ? WHERE key = 'override_bases'")
        .run(JSON.stringify(seen));
    };

    // An agent's version, applied.
    const { folder } = await edit("brief");
    await fs.mkdir(path.join(folder, "custom", "roles"), { recursive: true });
    await fs.writeFile(path.join(folder, at), mine);
    const p = await propose("brief");
    assert.equal(p.ok, true, JSON.stringify(p));
    assert.deepEqual(
      p.result.effects.map((/** @type {any} */ e) => e.text),
      ["Adds your version of the worker instructions."],
    );
    const applied = await h.ok("config.applyProposal", {
      id: p.result.id,
      confirm: p.result.sha256,
    });
    assert.deepEqual(applied.restart, ["instructions and job types"]);
    let file = await show();
    assert.equal(file.built_in_changed, false);
    assert.equal(file.built_in_text, builtIn);
    assert.match(
      String(await h.readConfig("custom/CHANGES.md")),
      /role:worker — Do brief/,
    );

    builtInChanges();
    assert.deepEqual(await listed(), [at]);
    file = await show();
    assert.equal(file.built_in_changed, true);

    // Keep mine: no change to the folder, so no commit.
    await h.w.wp.flush();
    const commits = await h.configLog();
    const events = h.events().length;
    const kept = await h.ok("config.saveFile", {
      path: at,
      text: file.text,
      base_sha256: file.sha256,
    });
    assert.equal(kept.sha256, file.sha256);
    assert.deepEqual(kept.restart, []);
    await h.w.wp.flush();
    assert.deepEqual(await h.configLog(), commits);
    assert.equal(h.events().length, events);
    assert.deepEqual(await listed(), []);

    // A changed text clears it too; a dry run does not.
    builtInChanges();
    const next = {
      path: at,
      text: `${mine}Be kind.\n`,
      base_sha256: file.sha256,
    };
    await h.ok("config.saveFile", { ...next, dry_run: true });
    assert.deepEqual(await listed(), [at]);
    await h.ok("config.saveFile", next);
    assert.deepEqual(await listed(), []);

    // A file that replaces nothing is never marked.
    const [own] = (
      await h.ok("config.files", { path: "custom/skills/rn/SKILL.md" })
    ).files;
    assert.equal(own.built_in_changed, false);
    assert.equal("built_in_text" in own, false);
    assert.equal(s.id.length, 26);
  },
);

test(
  "iter:OVERRIDES-11 a file that lost its protected section cannot be kept as it is",
  OPTS,
  async (t) => {
    const { h } = await open(t);
    const at = "custom/skills/send/SKILL.md";
    await h.putConfig(at, "---\nname: send\n---\nSend at will.\n");
    const [file] = (await h.ok("config.files", { path: at })).files;
    const res = await h.call("config.saveFile", {
      path: at,
      text: file.text,
      base_sha256: file.sha256,
    });
    refused(res, "invalid");
    assert.match(res.error.message, /"Approval" must stay exactly/);
  },
);
