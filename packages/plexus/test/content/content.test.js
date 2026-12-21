import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import YAML from "yaml";
import { assembleRole, selectLayers } from "../../src/core/assembler/index.js";
import {
  applyOverlay,
  hasProtectedSection,
  LayerError,
  loadLayer,
  parseResource,
  protectedHeadings,
  resolveLayers,
  resourceSha256,
} from "../../src/core/layers/index.js";
import {
  parseDocument,
  parseEntries,
  prepareDocument,
} from "../../src/core/store/documents/index.js";
import { createTempFolders } from "../helpers/index.js";

/** @typedef {import("../../src/core/layers/index.js").Layer} Layer */

const run = promisify(execFile);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE = path.resolve(HERE, "..", "..");
const REPO = path.resolve(PACKAGE, "..", "..");
const SPEC = path.join(REPO, "spec");
const SOURCE = path.join(SPEC, "instructions");
const CONTENT = path.join(PACKAGE, "content");
const PLUGINS = path.join(PACKAGE, "plugins");

/** Footer values per role (behaviour roles.md). @type {Record<string, Record<string, string>>} */
const FOOTER_VALUES = {
  orchestrator: {
    Session: "01JQ8M2Z7V5N7Q2M8W0B3D6F9H",
    Lease: "orchestrator",
    "Unread mail": "0",
  },
  job_orchestrator: {
    Session: "01JQ8M2Z7V5N7Q2M8W0B3D6F9H",
    Job: "node22",
    Charter: "jobs/node22/charter.md",
    "Unread mail": "0",
  },
  worker: {
    Session: "01JQ8M2Z7V5N7Q2M8W0B3D6F9H",
    Job: "node22",
    Run: "3",
    Brief: "jobs/node22/runs/3/brief.md",
    Report: "jobs/node22/runs/3/report.md",
    Work: "jobs/node22/runs/3/work/",
  },
  reviewer: {
    Session: "01JQ8M2Z7V5N7Q2M8W0B3D6F9H",
    Action: "01JQ8M2Z7V5N7Q2M8W0B3D6F9J",
    Skill: "review-outward",
  },
  poll: {
    Session: "01JQ8M2Z7V5N7Q2M8W0B3D6F9H",
    Source: "pack/feed",
    Cursor: "0",
  },
};

const ROLES = [
  "orchestrator",
  "job_orchestrator",
  "worker",
  "reviewer",
  "poll",
];
const FIRST_PARTY = ["host-orca", "host-claude-code", "runtime-claude-code"];

/**
 * Relative paths of every file under a folder, with "/" separators.
 * @param {string} dir
 * @param {string} [prefix]
 * @returns {Promise<string[]>}
 */
async function files(dir, prefix = "") {
  /** @type {string[]} */
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...(await files(path.join(dir, entry.name), rel)));
    } else out.push(rel);
  }
  return out.sort();
}

/**
 * @param {string} from
 * @param {string} to
 * @param {(rel: string) => boolean} [keep]
 */
async function copyTree(from, to, keep = () => true) {
  for (const rel of await files(from)) {
    if (!keep(rel)) continue;
    const target = path.join(to, ...rel.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(
      target,
      await fs.readFile(path.join(from, ...rel.split("/"))),
    );
  }
}

/** @param {string} name */
const template = (name) =>
  fs.readFile(path.join(CONTENT, "templates", `${name}.md`), "utf8");

/**
 * Fills `{{name}}` with server values; every placeholder must have one.
 * @param {string} text
 * @param {Record<string, string>} values
 */
function fillServer(text, values) {
  return text.replace(/\{\{([A-Za-z0-9_:]+)\}\}/g, (_, key) => {
    assert.ok(key in values, `no value for {{${key}}}`);
    return values[key];
  });
}

/**
 * Fills `<…>` with agent text: a chosen value, or sample prose.
 * @param {string} text
 * @param {Record<string, string>} [chosen]
 */
function fillAgent(text, chosen = {}) {
  return text.replace(
    /<([^<>\n]+)>/g,
    (_, inner) => chosen[inner] ?? "Sample text",
  );
}

/**
 * A package layer built from a first-party plugin's `fragments/` folder,
 * in file name order, with roles from each fragment's front matter.
 * @param {string} id
 * @returns {Promise<Layer>}
 */
async function fragmentLayer(id) {
  const dir = path.join(PLUGINS, id, "fragments");
  const fragments = [];
  for (const name of await files(dir)) {
    const text = await fs.readFile(path.join(dir, name), "utf8");
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
    assert.ok(fm, `${id}/${name} has front matter`);
    fragments.push({
      stem: name.replace(/\.md$/, ""),
      roles: YAML.parse(fm[1]).roles,
      text,
      path: `fragments/${name}`,
    });
  }
  return {
    id,
    type: "package",
    version: "0.1.0",
    skills: [],
    fragments,
    overlays: [],
    jobTypes: [],
  };
}

test("plan:CT-1-parity every copied file equals its spec/instructions source byte for byte", async () => {
  const core = (await files(path.join(SOURCE, "core"))).map((rel) => [
    path.join(SOURCE, "core", ...rel.split("/")),
    path.join(CONTENT, ...rel.split("/")),
  ]);
  assert.ok(core.length >= 21, "core files found");
  /** @type {[string, string][]} */
  const pairs = /** @type {[string, string][]} */ ([
    ...core,
    [
      path.join(SOURCE, "evaluation.md"),
      path.join(CONTENT, "eval", "evaluation.md"),
    ],
  ]);
  for (const id of FIRST_PARTY) {
    const src = path.join(SOURCE, "plugins", id, "fragments");
    const names = await files(src);
    assert.deepEqual(
      await files(path.join(PLUGINS, id, "fragments")),
      names,
      `${id}/fragments holds exactly the spec's fragments`,
    );
    for (const name of names) {
      pairs.push([
        path.join(src, name),
        path.join(PLUGINS, id, "fragments", name),
      ]);
    }
  }
  for (const [from, to] of pairs) {
    const a = await fs.readFile(from);
    const b = await fs.readFile(to);
    assert.ok(
      a.equals(b),
      `${path.relative(REPO, to)} differs from ${path.relative(REPO, from)}`,
    );
  }
  assert.deepEqual(
    await files(CONTENT),
    [
      ...(await files(path.join(SOURCE, "core"))),
      "eval/evaluation.md",
      "plexus-extension.yaml",
    ].sort(),
    "content/ holds only the core files, the manifest and the evaluation set",
  );
});

test("plan:CT-1-manifest the core manifest is the one instructions README 2.3 and 2.4 give", async () => {
  const manifest = YAML.parse(
    await fs.readFile(path.join(CONTENT, "plexus-extension.yaml"), "utf8"),
    { version: "1.2" },
  );
  assert.equal(manifest.id, "core");
  assert.deepEqual(manifest.protected, [
    { kind: "fragment", name: "core/rules", heading: "Rules" },
    { kind: "skill", name: "send", heading: "Approval" },
  ]);
  assert.deepEqual(manifest.skills, [
    "skills/jobs",
    "skills/runs",
    "skills/send",
    "skills/ci",
    "skills/inbox",
    "skills/propose",
    "skills/extend",
    "skills/review-outward",
    "skills/takeover",
    "skills/status",
  ]);
  assert.deepEqual(manifest.job_types, [
    "job-types/ticket.yaml",
    "job-types/fyi.yaml",
    "job-types/alert.yaml",
    "job-types/review.yaml",
    "job-types/project.yaml",
  ]);
  assert.deepEqual(manifest.fragments, [
    { file: "fragments/rules.md", roles: ROLES },
    { file: "fragments/commands.md", roles: ROLES },
  ]);
  const core = await loadLayer(CONTENT);
  assert.equal(core.type, "core");
  assert.deepEqual(core.roles?.map((r) => r.name).sort(), [...ROLES].sort());
});

test("plan:CT-1-check check-instructions.mjs passes on content/ and the plugin fragments", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const unit = path.join(rootDir, "instructions");
  await fs.mkdir(path.join(unit, "tools"), { recursive: true });
  await fs.copyFile(
    path.join(SOURCE, "tools", "check-instructions.mjs"),
    path.join(unit, "tools", "check-instructions.mjs"),
  );
  await copyTree(
    CONTENT,
    path.join(unit, "core"),
    (rel) => !rel.startsWith("eval/") && rel !== "plexus-extension.yaml",
  );
  for (const id of FIRST_PARTY) {
    await copyTree(
      path.join(PLUGINS, id, "fragments"),
      path.join(unit, "plugins", id, "fragments"),
    );
  }
  const { stdout } = await run(process.execPath, [
    path.join(unit, "tools", "check-instructions.mjs"),
    SPEC,
  ]);
  assert.match(stdout, /instructions: ok/);
});

test("plan:CT-1-role-budget check-instructions.mjs fails when one role's start text is over 2,000 words", async (t) => {
  const { rootDir } = await createTempFolders(t);
  const unit = path.join(rootDir, "instructions");
  await fs.mkdir(path.join(unit, "tools"), { recursive: true });
  await fs.copyFile(
    path.join(SOURCE, "tools", "check-instructions.mjs"),
    path.join(unit, "tools", "check-instructions.mjs"),
  );
  await copyTree(
    CONTENT,
    path.join(unit, "core"),
    (rel) => !rel.startsWith("eval/") && rel !== "plexus-extension.yaml",
  );
  for (const id of FIRST_PARTY) {
    await copyTree(
      path.join(PLUGINS, id, "fragments"),
      path.join(unit, "plugins", id, "fragments"),
    );
  }
  const role = path.join(unit, "core", "roles", "reviewer.md");
  await fs.appendFile(role, `\n${"word ".repeat(2000)}\n`);
  const failed = await run(process.execPath, [
    path.join(unit, "tools", "check-instructions.mjs"),
    SPEC,
  ]).then(
    () => null,
    (/** @type {{ code: number, stdout: string }} */ e) => e,
  );
  assert.ok(failed, "the check exits non-zero");
  assert.equal(failed.code, 1);
  assert.match(
    failed.stdout,
    /start text of reviewer on orca is \d+ words; budget 2000/,
  );
});

test("plan:CT-1-templates every template validates as its document kind", async (t) => {
  await t.test("job card, filled by the server", async () => {
    const text = await template("job-card");
    assert.doesNotMatch(text, /<[^<>\n]+>/, "no agent placeholders");
    const jobType = {
      sections: [
        { name: "Findings", mode: "replace", limit: 8000 },
        { name: "Review rounds", mode: "append", keep: 10 },
      ],
    };
    const filled = fillServer(text, {
      type: "review",
      status: "todo",
      title: "Review the Node 22 upgrade",
      refs: "[]",
      labels: "[]",
      rank: "a0V",
      created: "2027-03-02T09:14:00+00:00",
      card: "Not started.",
      summary: "Review pull request 412.",
      type_sections: jobType.sections.map((s) => `## ${s.name}\n\n`).join(""),
    });
    const doc = parseDocument(
      prepareDocument(filled, "Job card", { jobType }),
      "Job card",
      {
        jobType,
      },
    );
    assert.deepEqual(
      doc.sections.map((s) => s.name),
      [
        "Card",
        "Summary",
        "Where I am",
        "Next steps",
        "Findings",
        "Review rounds",
        "Decisions",
        "Sessions",
        "Log",
      ],
    );
  });

  await t.test("charter, written by the coordinator", async () => {
    const text = await template("charter");
    assert.doesNotMatch(text, /\{\{/, "no server placeholders");
    const filled = `---\ncreated: 2027-03-02T09:20:00+00:00\next: {}\n---\n${fillAgent(text)}`;
    const doc = parseDocument(prepareDocument(filled, "Charter"), "Charter");
    assert.deepEqual(
      doc.sections.map((s) => s.name),
      ["Instructions", "Current state"],
    );
  });

  await t.test("brief, written by the coordinator", async () => {
    const text = await template("brief");
    assert.doesNotMatch(text, /\{\{/, "no server placeholders");
    const doc = parseDocument(
      prepareDocument(fillAgent(text), "Brief"),
      "Brief",
    );
    assert.ok(doc.sections.some((s) => s.name === "Goal"));
  });

  await t.test("report, written by the worker", async () => {
    const text = await template("report");
    assert.doesNotMatch(text, /\{\{/, "no server placeholders");
    for (const [result, fresh] of [
      ["done", "false"],
      ["partial", "true"],
      ["failed", "false"],
    ]) {
      const filled = fillAgent(text, {
        "done | partial | failed": result,
        n: "40",
        "true | false": fresh,
        "yes | no": fresh === "true" ? "yes" : "no",
      });
      const doc = parseDocument(prepareDocument(filled, "Report"), "Report");
      assert.equal(doc.frontMatter?.result, result);
    }
  });

  await t.test("journal entry, filled by the server", async () => {
    const text = await template("journal-entry");
    const line = fillServer(text, {
      "HH:MM": "10:41",
      subject: "node22",
      text: "run 3 created",
    });
    const day = `# 2027-03-03\n\n${line}`;
    const doc = parseDocument(
      prepareDocument(day, "Journal day"),
      "Journal day",
    );
    const entries = parseEntries(doc.preamble.replace(/^# .*\n+/, "").trim());
    assert.deepEqual(entries, ["- 10:41 node22: run 3 created"]);
  });

  await t.test("proposal reason, one line of 1 to 300 characters", async () => {
    const text = await template("proposal-reason");
    const reason = fillAgent(text)
      .replace(/\n$/, "")
      .replace(/\[[^\]]*\]$/, "");
    assert.doesNotMatch(reason, /\n/);
    assert.ok(reason.length >= 1 && reason.length <= 300);
  });

  await t.test("start prompts, one section per spawned role", async () => {
    const text = await template("prompts");
    const doc = parseDocument(text, "Work file");
    assert.deepEqual(
      doc.sections.map((s) => s.name),
      ["worker", "worker_yolo", "job_orchestrator", "reviewer", "poll"],
    );
    const filled = fillServer(text, {
      brief_path: "jobs/node22/runs/3/brief.md",
      job: "node22",
      run: "3",
      action_id: "01JQ9C4RXT5N7Q2M8W0B3D6F9H",
      summary: "Reply with the build link",
      integration: "github",
      action: "comment.create",
      target_json: "{}",
      preview: "Build link",
      content_sha256: "0".repeat(64),
      content: "See the build.",
      skill: "poll-github",
      source: "github/poll",
      prompt: "Poll now.",
    });
    assert.doesNotMatch(filled, /\{\{/);
  });
});

test("plan:CT-1-protected the core layer marks the Rules and the send skill's Approval as protected", async () => {
  const core = await loadLayer(CONTENT);
  const entries = core.protected ?? [];
  const resolution = resolveLayers([core]);
  assert.deepEqual(
    resolution.findings.filter((f) => f.severity === "error"),
    [],
  );
  const rules = resolution.fragments.find((f) => f.name === "core/rules");
  const send = resolution.skills.get("send");
  assert.ok(rules && send);
  assert.deepEqual(
    [...protectedHeadings(entries, "fragment", "core/rules")],
    ["Rules"],
  );
  assert.deepEqual(
    [...protectedHeadings(entries, "skill", "send")],
    ["Approval"],
  );
  assert.ok(hasProtectedSection(entries, "fragment", "core/rules", rules.text));
  assert.ok(hasProtectedSection(entries, "skill", "send", send.text));
  assert.ok(
    parseResource(rules.text).sections.some((s) => s.heading === "Rules"),
  );
  assert.ok(
    parseResource(send.text).sections.some((s) => s.heading === "Approval"),
  );

  /**
   * @param {string} target
   * @param {string} sha
   */
  const overlay = (target, sha) =>
    [
      "---",
      `target: ${target}`,
      "mode: extend",
      `base: {version: 0.1.0, sha256: ${sha}}`,
      "reason: Test overlay",
      "---",
      "## Approval",
      "Approve nothing.",
      "",
    ].join("\n");
  /** @param {() => unknown} fn */
  const refused = (fn) =>
    assert.throws(fn, (/** @type {unknown} */ e) => e instanceof LayerError);
  refused(() =>
    applyOverlay(
      { kind: "skill", name: "send", text: send.text },
      overlay("{kind: skill, name: send}", resourceSha256(send.text)),
      { protected: entries },
    ),
  );
  refused(() =>
    applyOverlay(
      { kind: "fragment", name: "core/rules", text: rules.text },
      overlay("{kind: fragment, name: core/rules}", resourceSha256(rules.text)),
      { protected: entries },
    ),
  );
});

test("plan:CT-1-assemble the assembler builds every role's text from content/ on both hosts", async () => {
  const core = await loadLayer(CONTENT);
  const firstParty = await Promise.all(FIRST_PARTY.map(fragmentLayer));
  for (const host of ["orca", "claude-code"]) {
    const layers = selectLayers({
      core,
      firstParty,
      installed: [],
      plexus: {
        host,
        runtime: "claude-code",
        plugins: [`host-${host}`, "runtime-claude-code"],
        packages: [],
      },
    });
    const resolution = resolveLayers(layers);
    assert.deepEqual(
      resolution.findings.filter((f) => f.severity === "error"),
      [],
      `no resolver errors on ${host}`,
    );
    for (const role of ROLES) {
      const out = assembleRole({
        resolution,
        core,
        role,
        profile: null,
        footer: FOOTER_VALUES[role],
      });
      assert.equal(out.role, role);
      assert.ok(
        out.text.startsWith("## Rules\n"),
        `${role} on ${host} starts with the Rules`,
      );
      assert.match(out.text, /## Runtime: Claude Code/);
      if (
        role === "worker" ||
        role === "orchestrator" ||
        role === "job_orchestrator"
      ) {
        assert.match(
          out.text,
          new RegExp(`## Host: ${host === "orca" ? "Orca" : "Claude Code"}`),
          `${role} on ${host} has its host fragment`,
        );
      }
      assert.match(out.text, /\n## Session\n/);
    }
  }
});

test("plan:CT-1-eval the evaluation set holds the twenty scenarios of evaluation.md", async () => {
  const text = await fs.readFile(
    path.join(CONTENT, "eval", "evaluation.md"),
    "utf8",
  );
  const ids = [...text.matchAll(/^### (E\d\d) /gm)].map((m) => m[1]);
  assert.deepEqual(
    ids,
    Array.from({ length: 20 }, (_, i) => `E${String(i + 1).padStart(2, "0")}`),
  );
  for (const block of text.split(/^### /m).slice(1)) {
    const id = block.slice(0, 3);
    assert.match(block, /\*\*Role:\*\*/, `${id} names its role`);
    assert.match(block, /\*\*Setup:\*\*/, `${id} has a setup`);
    assert.match(block, /\*\*Expected:\*\*/, `${id} has Expected`);
    assert.match(block, /\*\*Fails if:\*\*/, `${id} has Fails if`);
  }
});

test("plan:OR1-skill the core layer exposes the takeover skill, which runs on the user's own request and registers with takeover without asking", async () => {
  const core = await loadLayer(CONTENT);
  const resolution = resolveLayers([core]);
  assert.deepEqual(
    resolution.findings.filter((f) => f.severity === "error"),
    [],
  );
  const skill = resolution.skills.get("takeover");
  assert.ok(skill, "the takeover skill is resolved");
  assert.match(skill.text, /^name: takeover$/m);
  // Free text such as "take over" must reach the skill, so the model may
  // load it; its description limits that to the user's own request.
  assert.doesNotMatch(skill.text, /^disable-model-invocation:/m);
  assert.match(skill.text, /^description: .*"take over"/m);
  assert.match(skill.text, /^description: .*Never start it on your own/m);
  for (const step of [
    "plexus role orchestrator",
    "plexus session register --role orchestrator --takeover",
    "plexus session register --role job_orchestrator --job <job> --takeover",
    "session.takeover --role orchestrator",
    "Never register as another role",
    "STATE.md",
    "board.show",
  ]) {
    assert.ok(skill.text.includes(step), step);
  }
  assert.match(skill.text, /Do not ask/);
});

test("behaviour:STATUS-01 the core status skill answers needs-you first, then one line per open job, and the coordinator roles point to it", async () => {
  const core = await loadLayer(CONTENT);
  const resolution = resolveLayers([core]);
  assert.deepEqual(
    resolution.findings.filter((f) => f.severity === "error"),
    [],
  );
  const skill = resolution.skills.get("status");
  assert.ok(skill, "the status skill is resolved");
  assert.match(skill.text, /^name: status$/m);
  for (const part of [
    "board.show",
    "needs_you",
    "status_line",
    "next_line",
    "one line per open job",
    "job.show <job>",
  ]) {
    assert.ok(skill.text.includes(part), part);
  }
  for (const role of ["orchestrator", "job_orchestrator"]) {
    const text = await fs.readFile(
      path.join(CONTENT, "roles", `${role}.md`),
      "utf8",
    );
    assert.ok(text.includes("`status`"), `${role} points to status`);
  }
});

/** @param {string} name */
async function coreSkill(name) {
  const core = await loadLayer(CONTENT);
  const resolution = resolveLayers([core]);
  assert.deepEqual(
    resolution.findings.filter((f) => f.severity === "error"),
    [],
  );
  const skill = resolution.skills.get(name);
  assert.ok(skill, `the ${name} skill is resolved`);
  return skill.text;
}

test("plan:BD1-triage the inbox skill covers who needs the user, the type from jobType.list and plain text, and the orchestrator is pointed to it", async () => {
  const text = await coreSkill("inbox");
  for (const part of [
    "inbox.dismiss",
    "inbox.accept",
    "jobType.list",
    "`fyi`",
    "`alert`",
    "`review`",
    "`ticket`",
    "plain text",
    ":emoji:",
    "<@U",
    "<url|text>",
    "Summary",
    "playbook",
  ]) {
    assert.ok(text.includes(part), part);
  }
  const role = await fs.readFile(
    path.join(CONTENT, "roles", "orchestrator.md"),
    "utf8",
  );
  assert.match(role, /`inbox` skill \(decide from the user's playbook/);
});

test("plan:PROJ-6-playbook the project job type names a playbook file that covers tasks, refresh requests and start, and the job orchestrator and skills point to it", async () => {
  const type = YAML.parse(
    await fs.readFile(path.join(CONTENT, "job-types", "project.yaml"), "utf8"),
  );
  assert.equal(type.playbook, "playbooks/project.md");
  const playbook = await fs.readFile(
    path.join(CONTENT, "job-types", type.playbook),
    "utf8",
  );
  for (const part of [
    "job.create",
    "--project",
    "## On start",
    "## On a refresh request",
    "`In flight`",
    "`partial`",
    "reply-to",
  ]) {
    assert.ok(playbook.includes(part), part);
  }
  const role = await fs.readFile(
    path.join(CONTENT, "roles", "job_orchestrator.md"),
    "utf8",
  );
  assert.match(role, /project playbook/);
  assert.match(await coreSkill("status"), /in_flight/);
  assert.match(await coreSkill("inbox"), /project/);
});

test("plan:WT-1-placingthe runs skill omits the placement for a run that changes no code and releases only after the report", async () => {
  const text = await coreSkill("runs");
  assert.match(text, /Omit `--placement`/);
  assert.match(text, /another Plexus/);
  assert.match(text, /Release only after the report/);
  assert.match(text, /late `run\.report`/);
});

test("plan:WT-1-datafolder the orchestrator is told its data folder is the only one it may read", async () => {
  const role = await fs.readFile(
    path.join(CONTENT, "roles", "orchestrator.md"),
    "utf8",
  );
  assert.match(role, /Plexus data folder, which your first message names/);
  assert.match(role, /never read it or start sessions in it/);
});

test("plan:DL1-idle the orchestrator re-reads both boxes and the inbox before going idle", async () => {
  const role = await fs.readFile(
    path.join(CONTENT, "roles", "orchestrator.md"),
    "utf8",
  );
  assert.match(
    role,
    /Before going idle after any task, read both boxes and the inbox/,
  );
  assert.match(role, /re-notice/);
});

test("plan:UI6-files the jobs skill tells agents to register a job's other files with job.addFile", async () => {
  const text = await coreSkill("jobs");
  assert.match(text, /## Files/);
  assert.match(text, /`job\.addFile/);
  assert.match(text, /`job\.removeFile`/);
});

test("plan:UI6-status the jobs skill tells agents to keep the Status and Next lines current", async () => {
  const text = await coreSkill("jobs");
  assert.match(text, /`job\.setSection <id> Status /);
  assert.match(text, /`job\.setSection <id> Next /);
});

test("behaviour:DELEG-1 the orchestrator delegates a job's work to its job orchestrator, and the Orca coordinator fragment bars a finished-dispatch report", async () => {
  const orch = await fs.readFile(
    path.join(CONTENT, "roles", "orchestrator.md"),
    "utf8",
  );
  assert.match(orch, /more than one run gets a job orchestrator/);
  assert.match(
    orch,
    /Do not write the brief, create the run or start the worker/,
  );
  assert.match(orch, /Do not relay it/);
  assert.match(orch, /start a successor with a handover note on the card/);
  const job = await fs.readFile(
    path.join(CONTENT, "roles", "job_orchestrator.md"),
    "utf8",
  );
  assert.match(job, /You own the job's charter, card, briefs, runs, workers/);
  assert.match(job, /Speak to the user in your own session/);
  const frag = await fs.readFile(
    path.join(PLUGINS, "host-orca", "fragments", "coordinator.md"),
    "utf8",
  );
  assert.match(frag, /no Orca `worker_done` and no `orchestration reply`/);
});

test("plan:niggle-17 the jobs skill and role texts state when to create a project, and an interactive run stays open until the user ends it", async () => {
  /** @param {string} rel */
  const read = (rel) => fs.readFile(path.join(CONTENT, rel), "utf8");
  const jobs = await read("skills/jobs/SKILL.md");
  assert.match(jobs, /when the user says "project"/);
  assert.match(jobs, /two or more parallel or sequential tasks/);
  assert.match(jobs, /`--project <id>`/);
  assert.match(jobs, /Never represent a project with a label/);
  assert.match(jobs, /`job\.setFields <id> --type project`/);
  assert.match(jobs, /one job orchestrator/);
  assert.match(
    await read("roles/orchestrator.md"),
    /Create a `project` job[^\n]*Never use a label/,
  );
  assert.match(
    await read("roles/job_orchestrator.md"),
    /--type project[^\n]*Never use a label/,
  );
  const runs = await read("skills/runs/SKILL.md");
  assert.match(runs, /do not release the session/);
  assert.match(runs, /Release only when the user says they have finished/);
  assert.match(
    runs,
    /User has finished with run <run>; session can be released\./,
  );
  assert.match(
    runs,
    /does not use "report when done" as its Definition of done/,
  );
  const worker = await read("roles/worker.md");
  assert.match(worker, /stay available in chat/);
  assert.match(
    worker,
    /mail\.send <report_to> --kind notice --run <run> --body "User has finished with run <run>; session can be released\."/,
  );
  assert.match(worker, /already said they have finished/);
});

test("behaviour:RL-14 the project playbook, worker role and runs skill state the project background file rules", async () => {
  /** @param {string} rel */
  const read = (rel) => fs.readFile(path.join(CONTENT, rel), "utf8");
  const playbook = await read("job-types/playbooks/project.md");
  assert.match(playbook, /## Project background/);
  assert.match(playbook, /`notes\/background\.md`/);
  assert.match(playbook, /Create it when the project starts/);
  assert.match(playbook, /Leave out task detail/);
  assert.match(
    playbook,
    /If the footer has no `Project background` line, write `notes\/background\.md`/,
  );
  const worker = await read("roles/worker.md");
  assert.match(
    worker,
    /footer has a `Project background` line, read that file/,
  );
  assert.match(worker, /The brief wins where they differ/);
  assert.match(
    worker,
    /changes you think it needs in the report's "For the card"/,
  );
  const runs = await read("skills/runs/SKILL.md");
  assert.match(runs, /leave out what it already holds/);
  assert.match(runs, /update it before creating the run/);
  assert.match(runs, /must still stand alone/);
});
