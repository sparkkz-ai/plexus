import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assembleRole,
  checkConfigSchema,
  footerLines,
  pluginPackageDefaults,
  pluginSettings,
  schemaDefaults,
  selectLayers,
} from "../../../src/core/assembler/index.js";
import {
  ConfigError,
  LAYER_LOCAL,
  LAYER_SETTINGS,
  loadSettings,
} from "../../../src/core/config/index.js";
import {
  LayerError,
  loadLayer,
  loadUserLayer,
  parseResource,
  resolveLayers,
} from "../../../src/core/layers/index.js";
import { createTempFolders } from "../../helpers/index.js";

/** @typedef {import("../../../src/core/layers/index.js").Layer} Layer */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..", "..", "..", "..");
const PACKAGE = path.join(REPO, "packages", "plexus");
const FIXTURES = path.join(HERE, "fixtures");

const ALL_ROLES = ["orchestrator", "job_orchestrator", "worker", "poll"];

const PROTECTED = [
  { kind: "fragment", name: "core/rules", heading: "Rules" },
  { kind: "skill", name: "send", heading: "Approval" },
];

/** @param {string} text */
const sha = (text) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * @param {string} file
 * @param {string} text
 */
async function write(file, text) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text);
}

/**
 * @param {string} from
 * @param {string} to
 */
async function copyTree(from, to) {
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const a = path.join(from, entry.name);
    const b = path.join(to, entry.name);
    if (entry.isDirectory()) await copyTree(a, b);
    else await fs.writeFile(b, await fs.readFile(a));
  }
}

const RULES =
  "---\nroles: [orchestrator, job_orchestrator, worker, poll]\n---\n## Rules\n\nRule one.\n\n### Approval\n\nNever send.\n";

/**
 * A core layer built in memory with one marker per resource.
 * @param {{ rules?: string, fragments?: { stem: string, roles: string[], text: string }[] }} [opts]
 * @returns {Layer}
 */
function memoryCore(opts = {}) {
  return {
    id: "core",
    type: "core",
    version: "1.0.0",
    protected: PROTECTED,
    roles: ALL_ROLES.map((role) => ({
      name: role,
      text: `# Role: ${role}\n\nRole text for ${role}.\n\n## Start\n\nStart ${role}.\n`,
      path: `roles/${role}.md`,
    })),
    skills: [
      {
        name: "send",
        text: "---\nname: send\ndescription: Send.\n---\n## Approval\n\nAsk.\n",
        path: "skills/send/SKILL.md",
      },
    ],
    fragments: [
      {
        stem: "rules",
        roles: ALL_ROLES,
        text: opts.rules ?? RULES,
        path: "fragments/rules.md",
      },
      {
        stem: "commands",
        roles: ALL_ROLES,
        text: "---\nroles: [orchestrator]\n---\n## Commands\n\nCall commands.\n",
        path: "fragments/commands.md",
      },
      ...(opts.fragments ?? []).map((f) => ({
        ...f,
        path: `fragments/${f.stem}.md`,
      })),
    ],
    overlays: [],
    jobTypes: [],
  };
}

/**
 * @param {string} id
 * @param {{ stem: string, roles: string[], job_types?: string[], modes?: string[], text: string }[]} fragments
 * @returns {Layer}
 */
function memoryPackage(id, fragments) {
  return {
    id,
    type: "package",
    version: "1.0.0",
    skills: [],
    fragments: fragments.map((f) => ({ ...f, path: `fragments/${f.stem}.md` })),
    overlays: [],
    jobTypes: [],
  };
}

/**
 * @param {{ stem: string, roles: string[], text: string }[]} fragments
 * @param {{ path: string, text: string }[]} [overlays]
 * @returns {Layer}
 */
function memoryUser(fragments, overlays = []) {
  return {
    id: "user",
    type: "user",
    version: null,
    skills: [],
    fragments: fragments.map((f) => ({
      ...f,
      path: `custom/fragments/${f.stem}.md`,
    })),
    overlays,
    jobTypes: [],
  };
}

/** Footer values per role (behaviour roles.md). */
const FOOTER = {
  orchestrator: { Session: "s1", Lease: "s1", "Unread mail": 0 },
  job_orchestrator: {
    Session: "s2",
    Job: "node22",
    Charter: "jobs/node22/charter.md",
    "Unread mail": 1,
  },
  worker: {
    Session: "s3",
    Job: "node22",
    Run: "3",
    Brief: "jobs/node22/runs/3/brief.md",
    Report: "jobs/node22/runs/3/report.md",
    Work: "jobs/node22/runs/3/work/",
  },
  poll: { Session: "s5", Source: "pack/poll", Cursor: 7 },
};

const WORKER_FOOTER = FOOTER.worker;

/**
 * Headings of the `## ` sections of a text, in order.
 * @param {string} text
 */
const headings = (text) => parseResource(text).sections.map((s) => s.heading);

test("plan:LY-2-golden-worker assembled worker text for the example layers equals the golden file", async (t) => {
  const { rootDir, configDir } = await createTempFolders(t);

  const coreDir = path.join(rootDir, "core");
  await copyTree(path.join(PACKAGE, "content"), coreDir);
  await write(
    path.join(coreDir, "plexus-extension.yaml"),
    [
      "id: core",
      "version: 1.0.0",
      "requires: {plexus: '*'}",
      "skills: [skills/jobs, skills/runs, skills/send, skills/inbox, skills/propose, skills/extend]",
      "fragments:",
      "  - {file: fragments/rules.md, roles: [orchestrator, job_orchestrator, worker, poll]}",
      "  - {file: fragments/commands.md, roles: [orchestrator, job_orchestrator, worker, poll]}",
      "protected:",
      "  - {kind: fragment, name: core/rules, heading: Rules}",
      "  - {kind: skill, name: send, heading: Approval}",
      "",
    ].join("\n"),
  );

  // First-party packages with the fragments and roles of instructions README 4.
  /** @type {Record<string, [string, string[]][]>} */
  const firstPartyFragments = {
    "host-orca": [
      ["coordinator", ["orchestrator", "job_orchestrator"]],
      ["worker", ["worker"]],
    ],
    "host-claude-code": [
      ["coordinator", ["orchestrator", "job_orchestrator"]],
      ["worker", ["worker"]],
    ],
    "runtime-claude-code": [["runtime", ALL_ROLES]],
    "integration-github": [],
  };
  /** @type {Layer[]} */
  const firstParty = [];
  for (const [id, fragments] of Object.entries(firstPartyFragments)) {
    const dir = path.join(rootDir, id);
    const lines = [`id: ${id}`, "version: 1.0.0", "requires: {plexus: '*'}"];
    if (fragments.length > 0) lines.push("fragments:");
    for (const [stem, roles] of fragments) {
      lines.push(
        `  - {file: fragments/${stem}.md, roles: [${roles.join(", ")}]}`,
      );
      await write(
        path.join(dir, "fragments", `${stem}.md`),
        await fs.readFile(
          path.join(PACKAGE, "plugins", id, "fragments", `${stem}.md`),
          "utf8",
        ),
      );
    }
    await write(
      path.join(dir, "plexus-extension.yaml"),
      `${lines.join("\n")}\n`,
    );
    firstParty.push(await loadLayer(dir));
  }

  const example = path.join(PACKAGE, "test/fixtures/examples/config-folder");
  await copyTree(path.join(example, "custom"), path.join(configDir, "custom"));
  const profile = await fs.readFile(
    path.join(example, "config", "profile.md"),
    "utf8",
  );

  const core = await loadLayer(coreDir);
  const user = await loadUserLayer(configDir);
  const layers = selectLayers({
    core,
    firstParty,
    installed: [],
    user,
    plexus: {
      host: "orca",
      runtime: "claude-code",
      plugins: ["host-orca", "runtime-claude-code", "integration-github"],
      packages: [{ id: "example-team-pack" }],
    },
  });
  assert.deepEqual(
    layers.map((l) => l.id),
    ["core", "host-orca", "runtime-claude-code", "integration-github", "user"],
  );
  const resolution = resolveLayers(layers);

  const out = assembleRole({
    resolution,
    core,
    role: "worker",
    profile,
    footer: {
      Session: "01JQ8M2Z7V5N7Q2M8W0B3D6F9H",
      Job: "node22",
      Run: "3",
      Brief: "jobs/node22/runs/3/brief.md",
      Report: "jobs/node22/runs/3/report.md",
      Work: "jobs/node22/runs/3/work/",
    },
  });
  const golden = (
    await fs.readFile(path.join(FIXTURES, "worker.golden.txt"), "utf8")
  ).replace(/\r\n?/g, "\n");
  assert.equal(out.role, "worker");
  assert.equal(out.text, golden);
  assert.equal(out.sha256, sha(golden));
});

test("plan:LY-2-1 assembly order of instructions README 2.2 for each role", () => {
  const core = memoryCore({
    fragments: [
      {
        stem: "worker-only",
        roles: ["worker"],
        text: "## Core worker note\n\nW.\n",
      },
    ],
  });
  const first = memoryPackage("host-orca", [
    {
      stem: "coordinator",
      roles: ["orchestrator", "job_orchestrator"],
      text: "---\nroles: [orchestrator]\n---\n## Host coordinator\n\nH.\n",
    },
    { stem: "worker", roles: ["worker"], text: "## Host worker\n\nHW.\n" },
  ]);
  const runtime = memoryPackage("runtime-claude-code", [
    { stem: "runtime", roles: ALL_ROLES, text: "## Runtime\n\nR.\n" },
  ]);
  const packB = memoryPackage("pack-b", [
    { stem: "b2", roles: ALL_ROLES, text: "## Pack B two\n\nB2.\n" },
    { stem: "b1", roles: ALL_ROLES, text: "## Pack B one\n\nB1.\n" },
  ]);
  const packA = memoryPackage("pack-a", [
    { stem: "a", roles: ["poll"], text: "## Pack A\n\nA.\n" },
  ]);
  // The rules fragment listed last in the user layer still comes first.
  const user = memoryUser(
    [
      {
        stem: "a-first",
        roles: ALL_ROLES,
        text: "---\nroles: [worker]\n---\n## User A\n\nUA.\n",
      },
      { stem: "b-second", roles: ["poll"], text: "## User B\n\nUB.\n" },
    ],
    [
      {
        path: "custom/overlays/roles/worker.md",
        text: "---\ntarget: {kind: role, name: worker}\nmode: extend\nbase: {version: 1.0.0, sha256: aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}\nreason: Add a step\n---\n## Start\n\nStart worker, overlaid.\n",
      },
    ],
  );
  const layers = selectLayers({
    core,
    firstParty: [runtime, first],
    installed: [packA, packB],
    user,
    plexus: {
      host: "orca",
      runtime: "claude-code",
      plugins: ["host-orca", "runtime-claude-code"],
      packages: [
        "pack-b",
        { id: "pack-a", source: "pack-a@1.0.0", version: "1.0.0" },
      ],
    },
  });
  assert.deepEqual(
    layers.map((l) => l.id),
    ["core", "host-orca", "runtime-claude-code", "pack-b", "pack-a", "user"],
  );
  const resolution = resolveLayers(layers);

  /** @type {Record<string, string[]>} */
  const expected = {
    orchestrator: [
      "Rules",
      "Start",
      "Commands",
      "Host coordinator",
      "Runtime",
      "Pack B two",
      "Pack B one",
      "User A",
      "Profile",
      "Session",
    ],
    job_orchestrator: [
      "Rules",
      "Start",
      "Commands",
      "Host coordinator",
      "Runtime",
      "Pack B two",
      "Pack B one",
      "User A",
      "Profile",
      "Playbook: bugfix",
      "Charter",
      "Session",
    ],
    worker: [
      "Rules",
      "Start",
      "Commands",
      "Core worker note",
      "Host worker",
      "Runtime",
      "Pack B two",
      "Pack B one",
      "User A",
      "Profile",
      "Playbook: bugfix",
      "Session",
    ],
    poll: [
      "Rules",
      "Start",
      "Commands",
      "Runtime",
      "Pack B two",
      "Pack B one",
      "Pack A",
      "User A",
      "User B",
      "Profile",
      "Session",
    ],
  };
  for (const role of ALL_ROLES) {
    const withJob = role === "job_orchestrator" || role === "worker";
    const out = assembleRole({
      resolution,
      core,
      role,
      profile: "---\nx: 1\n---\nI like short answers.\n",
      ...(withJob
        ? {
            playbook: {
              type: "bugfix",
              text: "---\nname: bugfix\n---\nReproduce first.\n",
            },
            charter: {
              instructions: "Fix the bug.",
              current_state: "Reproduced.",
            },
          }
        : {}),
      footer: FOOTER[/** @type {keyof typeof FOOTER} */ (role)],
    });
    assert.deepEqual(headings(out.text), expected[role], role);
    assert.ok(out.text.startsWith("## Rules\n\nRule one.\n"), role);
    assert.ok(!out.text.includes("roles: ["), `${role}: front matter removed`);
    assert.ok(
      !out.text.includes("name: bugfix"),
      `${role}: front matter removed`,
    );
    assert.ok(
      !out.text.includes("\n\n\n"),
      `${role}: one blank line between parts`,
    );
    assert.ok(
      out.text.endsWith(
        `${Object.entries(FOOTER[/** @type {keyof typeof FOOTER} */ (role)])
          .map(([k, v]) => `${k}: ${v}`)
          .join("\n")}\n`,
      ),
      role,
    );
    assert.ok(
      out.text.includes(
        `# Role: ${role}\n\nRole text for ${role}.\n\n## Start`,
      ),
      role,
    );
    assert.ok(
      out.text.includes("## Profile\n\nI like short answers.\n\n"),
      role,
    );
    assert.equal(out.sha256, sha(out.text));
    if (role === "worker") {
      assert.ok(out.text.includes("## Start\n\nStart worker, overlaid.\n"));
      assert.ok(
        out.text.includes(
          "## Playbook: bugfix\n\nReproduce first.\n\n## Session",
        ),
      );
      assert.ok(
        !out.text.includes("## Charter"),
        "charter only for job_orchestrator",
      );
    }
    if (role === "job_orchestrator") {
      assert.ok(
        out.text.includes(
          "## Charter\n\n### Instructions\n\nFix the bug.\n\n### Current state\n\nReproduced.\n\n## Session",
        ),
      );
    }
  }

  // Without a job there is no playbook or charter; an empty profile has no part.
  const plain = assembleRole({
    resolution,
    core,
    role: "worker",
    footer: FOOTER.worker,
  });
  assert.deepEqual(headings(plain.text), [
    "Rules",
    "Start",
    "Commands",
    "Core worker note",
    "Host worker",
    "Runtime",
    "Pack B two",
    "Pack B one",
    "User A",
    "Session",
  ]);

  // iter:DIRECT-WORK-10: Direct work follows the Rules, from the send policy;
  // poll sessions have none.
  const direct = [{ outlet: "github", name: "push", commands: ["git push"] }];
  const text = (/** @type {any} */ more) =>
    assembleRole({
      resolution,
      core,
      role: "worker",
      footer: FOOTER.worker,
      ...more,
    }).text;
  assert.deepEqual(headings(text({ direct })).slice(0, 3), [
    "Rules",
    "Direct work",
    "Start",
  ]);
  assert.match(text({ direct }), /- github push: `git push`\n/);
  assert.match(
    text({ direct: [] }),
    /## Direct work\n\nNone: every outward action goes through the outbox\./,
  );
  assert.doesNotMatch(
    text({ direct, role: "poll", footer: FOOTER.poll }),
    /## Direct work/,
  );

  // Host and runtime fragments of a package that is not selected are not used.
  const other = selectLayers({
    core,
    firstParty: [first, runtime],
    installed: [],
    plexus: {
      host: "claude-code",
      runtime: "claude-code",
      plugins: ["host-orca", "runtime-claude-code"],
      packages: [],
    },
  });
  assert.deepEqual(
    other.map((l) => l.id),
    ["core", "runtime-claude-code"],
  );
});

test("plan:LY-2-2 the server refuses to assemble a role whose protected text differs (L5)", () => {
  const core = memoryCore();
  const resolution = resolveLayers([core]);
  assert.doesNotThrow(() =>
    assembleRole({ resolution, core, role: "worker", footer: FOOTER.worker }),
  );

  /** @param {() => unknown} fn */
  const refusesL5 = (fn) =>
    assert.throws(fn, (/** @type {any} */ e) => {
      assert.ok(e instanceof LayerError, String(e));
      assert.equal(e.rule, "L5");
      assert.equal(e.code, "invalid");
      return true;
    });

  // The resolver marked core/rules as failing L5.
  const failed = resolveLayers([core]);
  const rules = failed.fragments.find((f) => f.name === "core/rules");
  assert.ok(rules);
  rules.error = new LayerError(
    "protected section Rules of fragment:core/rules differs from the core",
    "L5",
  );
  for (const role of ALL_ROLES) {
    refusesL5(() =>
      assembleRole({ resolution: failed, core, role, footer: WORKER_FOOTER }),
    );
  }

  // The resolved Rules text differs from the core's although no error was set.
  const tampered = resolveLayers([core]);
  const r2 = tampered.fragments.find((f) => f.name === "core/rules");
  assert.ok(r2);
  r2.text = r2.text.replace("Never send.", "Send when sure.");
  refusesL5(() =>
    assembleRole({
      resolution: tampered,
      core,
      role: "worker",
      footer: WORKER_FOOTER,
    }),
  );

  // Text added after the Rules inside the rules fragment is refused too.
  const extended = resolveLayers([core]);
  const r3 = extended.fragments.find((f) => f.name === "core/rules");
  assert.ok(r3);
  r3.text += "\n## Extra\n\nMore.\n";
  refusesL5(() =>
    assembleRole({
      resolution: extended,
      core,
      role: "worker",
      footer: WORKER_FOOTER,
    }),
  );

  // A missing core/rules fragment means no Rules: refused.
  const missing = resolveLayers([core]);
  missing.fragments = missing.fragments.filter((f) => f.name !== "core/rules");
  refusesL5(() =>
    assembleRole({
      resolution: missing,
      core,
      role: "worker",
      footer: WORKER_FOOTER,
    }),
  );

  // A failing protected section in the send skill does not stop role text.
  const skillFailed = resolveLayers([core]);
  const send = skillFailed.skills.get("send");
  assert.ok(send);
  send.error = new LayerError("protected section Approval differs", "L5");
  assert.doesNotThrow(() =>
    assembleRole({
      resolution: skillFailed,
      core,
      role: "worker",
      footer: WORKER_FOOTER,
    }),
  );

  // A role resource the resolver failed is refused.
  const roleFailed = resolveLayers([core]);
  const worker = roleFailed.roles.get("worker");
  assert.ok(worker);
  worker.error = new LayerError("worker failed", "L5");
  refusesL5(() =>
    assembleRole({
      resolution: roleFailed,
      core,
      role: "worker",
      footer: WORKER_FOOTER,
    }),
  );
});

test("plan:LY-2-3 fragments are joined safely: an open fence is closed at the end of its part", () => {
  const core = memoryCore();
  const pack = memoryPackage("pack-a", [
    {
      stem: "open",
      roles: ["worker"],
      text: "## Open fence\n\n````sh\nnpm test\n```\nstill code\n",
    },
    {
      stem: "next",
      roles: ["worker"],
      text: "## Next\n\nAfter.\n\n~~~\nunclosed tilde\n",
    },
  ]);
  const user = memoryUser([
    { stem: "sneaky", roles: ["worker"], text: "## Sneaky\n\n```\n" },
  ]);
  const layers = selectLayers({
    core,
    installed: [pack],
    user,
    plexus: {
      host: "orca",
      runtime: "claude-code",
      plugins: [],
      packages: ["pack-a"],
    },
  });
  const out = assembleRole({
    resolution: resolveLayers(layers),
    core,
    role: "worker",
    profile: "Short answers.\n",
    footer: FOOTER.worker,
  });
  assert.ok(out.text.includes("```\nstill code\n````\n\n## Next\n"), out.text);
  assert.ok(
    out.text.includes("~~~\nunclosed tilde\n~~~\n\n## Sneaky\n"),
    out.text,
  );
  assert.ok(
    out.text.includes("## Sneaky\n\n```\n```\n\n## Profile\n"),
    out.text,
  );
  // Every part's heading is a section of the assembled text.
  assert.deepEqual(headings(out.text), [
    "Rules",
    "Start",
    "Commands",
    "Open fence",
    "Next",
    "Sneaky",
    "Profile",
    "Session",
  ]);
  // The Rules come first and equal the core's.
  assert.ok(
    out.text.startsWith(
      "## Rules\n\nRule one.\n\n### Approval\n\nNever send.\n\n# Role: worker",
    ),
  );

  // A fragment whose text holds a protected heading only inside a fence is fine.
  const fenced = memoryPackage("pack-f", [
    {
      stem: "f",
      roles: ["worker"],
      text: "## Example\n\n```md\n## Rules\n```\n",
    },
  ]);
  const ok = assembleRole({
    resolution: resolveLayers([core, fenced]),
    core,
    role: "worker",
    footer: WORKER_FOOTER,
  });
  assert.ok(ok.text.includes("```md\n## Rules\n```\n"));
});

test("plan:LY-2-4 package config default values form the package layer", async (t) => {
  const schema = {
    type: "object",
    properties: {
      user: { type: "string" },
      poll: { type: "string", default: "10m" },
      limits: {
        type: "object",
        default: { pages: 1 },
        properties: {
          pages: { type: "integer", default: 3 },
          per_page: { type: "integer", default: 50 },
        },
      },
      labels: { type: "array", items: { type: "string" }, default: ["a"] },
    },
  };
  assert.deepEqual(schemaDefaults(schema), {
    poll: "10m",
    limits: { pages: 1, per_page: 50 },
    labels: ["a"],
  });
  assert.deepEqual(schemaDefaults({ type: "object" }), {});

  const defaults = pluginPackageDefaults([
    {
      pluginId: "integration-fake",
      packageId: "fake-pack",
      packageSchema: schema,
    },
    {
      pluginId: "host-fake",
      packageId: "fake-pack",
      packageSchema: schema,
      pluginSchema: {
        type: "object",
        properties: { run: { type: "boolean", default: true } },
      },
    },
    { pluginId: "runtime-fake", packageId: "fake-pack" },
  ]);
  assert.deepEqual(defaults, [
    {
      pluginId: "integration-fake",
      packageId: "fake-pack",
      defaults: {
        poll: "10m",
        limits: { pages: 1, per_page: 50 },
        labels: ["a"],
      },
    },
    { pluginId: "host-fake", packageId: "fake-pack", defaults: { run: true } },
    { pluginId: "runtime-fake", packageId: "fake-pack", defaults: {} },
  ]);

  const { configDir } = await createTempFolders(t);
  const { settings, sources } = await loadSettings({
    configDir,
    env: {},
    packageDefaults: defaults,
  });
  assert.equal(settings.plugins["integration-fake"].poll, "10m");
  assert.equal(sources["plugins.integration-fake.poll"], "package fake-pack");
  assert.equal(
    sources["plugins.integration-fake.limits.per_page"],
    "package fake-pack",
  );
  assert.equal(settings.plugins["host-fake"].run, true);
});

test("plan:LY-2-5 a secret-named schema property is an M8 error unless it holds a secret name marked x-secret-name", () => {
  assert.deepEqual(
    checkConfigSchema({
      type: "object",
      properties: {
        user: { type: "string" },
        token_secret: { type: "string", "x-secret-name": true },
      },
    }),
    [],
  );
  const problems = checkConfigSchema({
    type: "object",
    properties: {
      api_token: { type: "string" },
      client_secret: { type: "string", "x-secret-name": false },
      db_password: { type: "string" },
      nested: {
        type: "object",
        properties: { signing_key: { type: "string" } },
      },
      list: {
        type: "array",
        items: {
          type: "object",
          properties: { webhook_secret: { type: "string" } },
        },
      },
      count_key: { type: "integer", "x-secret-name": true },
      keyring: { type: "string" },
    },
  });
  assert.deepEqual(
    problems.map((p) => [p.rule, p.code, p.pointer]),
    [
      ["M8", "invalid", "/properties/api_token"],
      ["M8", "invalid", "/properties/client_secret"],
      ["M8", "invalid", "/properties/db_password"],
      ["M8", "invalid", "/properties/nested/properties/signing_key"],
      ["M8", "invalid", "/properties/list/items/properties/webhook_secret"],
      ["M8", "invalid", "/properties/count_key"],
    ],
  );
  for (const p of problems) assert.equal(typeof p.message, "string");

  // M8 also needs a valid JSON Schema with root type object.
  assert.deepEqual(
    checkConfigSchema({ type: "array" }).map((p) => [p.rule, p.pointer]),
    [["M8", "/type"]],
  );
  assert.deepEqual(
    checkConfigSchema({
      type: "object",
      properties: { a: { type: "nope" } },
    }).map((p) => p.rule),
    ["M8"],
  );
});

test("plan:LY-2-6 keys under plugins. for a plugin that is not installed are a doctor warning", async (t) => {
  const { configDir } = await createTempFolders(t);
  await write(
    path.join(configDir, "config", "settings.yaml"),
    "plugins:\n  integration-fake: {channel: general}\n  integration-gone: {x: 1}\n",
  );
  await write(
    path.join(configDir, "config", "local.yaml"),
    "plugins:\n  host-gone: {y: 2}\n",
  );
  const plugins = [{ pluginId: "integration-fake", packageId: "fake-pack" }];
  const { settings, sources } = await loadSettings({
    configDir,
    env: {},
    packageDefaults: pluginPackageDefaults(plugins),
  });
  const result = pluginSettings({ settings, sources, plugins });
  assert.deepEqual(result.plugins.get("integration-fake"), {
    ok: true,
    config: { channel: "general" },
  });
  assert.equal(result.plugins.has("integration-gone"), false);
  assert.deepEqual(
    result.findings.map((f) => [f.check, f.severity, f.key, f.layer]),
    [
      ["config", "warn", "plugins.host-gone", LAYER_LOCAL],
      ["config", "warn", "plugins.integration-gone", LAYER_SETTINGS],
    ],
  );
  for (const f of result.findings) assert.match(f.message, /not installed/);
});

test("kit:L-4 a plugin config subtree set in every settings layer gives the documented value and layer and is validated by the plugin's schema", async (t) => {
  const packageSchema = {
    type: "object",
    additionalProperties: false,
    required: ["channel"],
    properties: {
      channel: { type: "string" },
      poll: { type: "string", default: "10m" },
      pages: { type: "integer", minimum: 1, default: 1 },
      limits: {
        type: "object",
        additionalProperties: false,
        properties: {
          per_page: { type: "integer", default: 50 },
          max: { type: "integer", default: 100 },
        },
      },
      tags: { type: "array", items: { type: "string" }, default: ["x", "y"] },
      api_token: {
        type: "string",
        "x-secret-name": true,
        default: "FAKE_TOKEN",
      },
    },
  };
  // A per-plugin schema overrides the package's for that plugin.
  const hostSchema = {
    type: "object",
    additionalProperties: false,
    properties: { run: { type: "boolean", default: false } },
  };
  const plugins = [
    { pluginId: "integration-fake", packageId: "fake-pack", packageSchema },
    {
      pluginId: "host-fake",
      packageId: "fake-pack",
      packageSchema,
      pluginSchema: hostSchema,
    },
  ];
  assert.deepEqual(checkConfigSchema(packageSchema), []);

  /**
   * @param {string} settingsYaml
   * @param {string} localYaml
   * @param {Record<string, string>} [env]
   */
  const load = async (settingsYaml, localYaml, env = {}) => {
    const { configDir } = await createTempFolders(t);
    await write(path.join(configDir, "config", "settings.yaml"), settingsYaml);
    await write(path.join(configDir, "config", "local.yaml"), localYaml);
    const loaded = await loadSettings({
      configDir,
      env,
      packageDefaults: pluginPackageDefaults(plugins),
    });
    return { ...loaded, ...pluginSettings({ ...loaded, plugins }) };
  };

  const r = await load(
    [
      "server: {port: 7421}",
      "plugins:",
      "  integration-fake:",
      "    channel: general",
      "    pages: 2",
      "    limits: {per_page: 20}",
      "    tags: [a]",
      "",
    ].join("\n"),
    [
      "plugins:",
      "  integration-fake:",
      "    pages: 4",
      "    limits: {max: 10}",
      "  host-fake: {run: true}",
      "",
    ].join("\n"),
    { PLEXUS_CONFIG__SERVER__PORT: "7422" },
  );
  assert.deepEqual(r.plugins.get("integration-fake"), {
    ok: true,
    config: {
      channel: "general",
      poll: "10m",
      pages: 4,
      limits: { per_page: 20, max: 10 },
      tags: ["a"],
      api_token: "FAKE_TOKEN",
    },
  });
  assert.deepEqual(r.plugins.get("host-fake"), {
    ok: true,
    config: { run: true },
  });
  assert.equal(r.sources["plugins.integration-fake.poll"], "package fake-pack");
  assert.equal(r.sources["plugins.integration-fake.channel"], LAYER_SETTINGS);
  assert.equal(r.sources["plugins.integration-fake.pages"], LAYER_LOCAL);
  assert.equal(
    r.sources["plugins.integration-fake.limits.per_page"],
    LAYER_SETTINGS,
  );
  assert.equal(r.sources["plugins.integration-fake.limits.max"], LAYER_LOCAL);
  assert.equal(r.sources["plugins.integration-fake.tags"], LAYER_SETTINGS);
  assert.equal(r.sources["plugins.host-fake.run"], LAYER_LOCAL);
  assert.equal(r.sources["server.port"], "environment");
  assert.deepEqual(r.findings, []);

  // Plugin ids contain hyphens, so the environment layer cannot set plugins.<id> keys.
  await assert.rejects(
    load("plugins: {integration-fake: {channel: c}}\n", "{}\n", {
      "PLEXUS_CONFIG__PLUGINS__INTEGRATION-FAKE__PAGES": "3",
    }),
    (/** @type {any} */ e) =>
      e instanceof ConfigError && e.layer === "environment",
  );

  // A value that fails the plugin's schema: JSON Pointer and the layer it came from.
  const bad = await load(
    "plugins:\n  integration-fake: {channel: general}\n",
    "plugins:\n  integration-fake: {pages: 0}\n  host-fake: {run: yes-please}\n",
  );
  assert.deepEqual(bad.plugins.get("integration-fake"), {
    ok: false,
    reason: "config_invalid",
    error: {
      code: "invalid",
      pointer: "/plugins/integration-fake/pages",
      key: "plugins.integration-fake.pages",
      layer: LAYER_LOCAL,
      message: bad.plugins.get("integration-fake")?.error?.message,
    },
  });
  assert.match(
    String(bad.plugins.get("integration-fake")?.error?.message),
    /config\/local\.yaml/,
  );
  const host = bad.plugins.get("host-fake");
  assert.equal(host?.ok, false);
  assert.equal(host?.error?.pointer, "/plugins/host-fake/run");
  assert.equal(host?.error?.layer, LAYER_LOCAL);

  // A key the plugin's schema does not allow, from config/settings.yaml.
  const extra = await load(
    "plugins:\n  integration-fake: {channel: general, colour: red}\n",
    "{}\n",
  );
  assert.equal(
    extra.plugins.get("integration-fake")?.error?.pointer,
    "/plugins/integration-fake/colour",
  );
  assert.equal(
    extra.plugins.get("integration-fake")?.error?.layer,
    LAYER_SETTINGS,
  );

  // A missing required key has no layer of its own: the highest layer that
  // set any part of the plugin's subtree is named.
  const missing = await load(
    "{}\n",
    "plugins:\n  integration-fake: {pages: 2}\n",
  );
  const err = missing.plugins.get("integration-fake")?.error;
  assert.equal(err?.pointer, "/plugins/integration-fake/channel");
  assert.equal(err?.layer, LAYER_LOCAL);
  assert.match(String(err?.message), /channel/);
});

test("plan:IR-1 the worker footer has a Mode line only when a Mode value is given", () => {
  const base = FOOTER.worker;
  assert.equal(
    footerLines("worker", base).some((l) => l.startsWith("Mode:")),
    false,
  );
  const lines = footerLines("worker", { ...base, Mode: "interactive" });
  assert.equal(lines.at(-1), "Mode: interactive");
  assert.equal(lines.length, 7);
  assert.throws(
    () =>
      footerLines("job_orchestrator", {
        ...FOOTER.job_orchestrator,
        Mode: "x",
      }),
    /no field Mode/,
  );
});

test("plan:FU-7-3 the footer is one <Label>: <value> line per field in table order; the charter parts are ### headings (SCR-032)", () => {
  /** @type {Record<string, Record<string, string | number>>} */
  const values = {
    orchestrator: { "Unread mail": 0, Lease: "s1", Session: "s1" },
    job_orchestrator: {
      Charter: "jobs/node22/charter.md",
      "Unread mail": 1,
      Job: "node22",
      Session: "s2",
    },
    worker: {
      Work: "jobs/node22/runs/3/work/",
      Report: "jobs/node22/runs/3/report.md",
      Brief: "jobs/node22/runs/3/brief.md",
      Run: 3,
      Job: "node22",
      Session: "s3",
    },
    poll: { Cursor: 7, Source: "pack/poll", Session: "s5" },
  };
  for (const role of ALL_ROLES) {
    assert.deepEqual(
      footerLines(role, values[role]),
      Object.entries(FOOTER[/** @type {keyof typeof FOOTER} */ (role)]).map(
        ([k, v]) => `${k}: ${v}`,
      ),
      role,
    );
  }

  // A missing field, a field of another role, an unknown role and a value
  // that would start a second line are programming errors.
  assert.throws(() => footerLines("poll", { Session: "s5", Source: "p" }));
  assert.throws(() => footerLines("poll", { ...values.poll, Job: "node22" }));
  assert.throws(() => footerLines("nobody", {}));
  assert.throws(() =>
    footerLines("poll", { ...values.poll, Source: "a1\nBrief: x" }),
  );

  // assembleRole takes the field values and renders the footer itself.
  const core = memoryCore();
  const resolution = resolveLayers([core]);
  const out = assembleRole({
    resolution,
    core,
    role: "job_orchestrator",
    charter: { instructions: "Ship it.\n", current_state: "Started.\n" },
    footer: values.job_orchestrator,
  });
  assert.ok(
    out.text.endsWith(
      [
        "## Charter",
        "",
        "### Instructions",
        "",
        "Ship it.",
        "",
        "### Current state",
        "",
        "Started.",
        "",
        "## Session",
        "",
        ...Object.entries(FOOTER.job_orchestrator).map(
          ([k, v]) => `${k}: ${v}`,
        ),
        "",
      ].join("\n"),
    ),
    out.text,
  );
});

test("plan:FU-7-4 the assembler's L4 check compares headings after normalising them (SCR-029)", () => {
  const core = memoryCore();
  for (const heading of ["##  rules ##", "## APPROVAL", "Rules\n-----"]) {
    const resolution = resolveLayers([core]);
    const commands = resolution.fragments.find(
      (f) => f.name === "core/commands",
    );
    assert.ok(commands);
    commands.text += `\n${heading}\n\nForged.\n`;
    assert.throws(
      () =>
        assembleRole({
          resolution,
          core,
          role: "worker",
          footer: FOOTER.worker,
        }),
      (/** @type {any} */ e) => {
        assert.ok(e instanceof LayerError, String(e));
        assert.equal(e.rule, "L4", heading);
        return true;
      },
    );
  }
});

test("plan:FU-7-5 a required key that no layer sets names the package layer (config.md 1, SCR-032)", () => {
  const plugins = [
    {
      pluginId: "integration-fake",
      packageId: "fake-pack",
      packageSchema: {
        type: "object",
        required: ["channel"],
        properties: { channel: { type: "string" } },
      },
    },
  ];
  const { plugins: out } = pluginSettings({
    settings: {},
    sources: {},
    plugins,
  });
  const err = out.get("integration-fake")?.error;
  assert.equal(err?.pointer, "/plugins/integration-fake/channel");
  assert.equal(err?.layer, "package fake-pack");
  assert.match(String(err?.message), /^package fake-pack: /);
});

/**
 * The headings of the text assembled for `role` from one package of fragments.
 * @param {{ stem: string, roles: string[], job_types?: string[], modes?: string[], text: string }[]} fragments
 * @param {string} role
 * @param {{ jobType?: string | null, mode?: string | null }} [context]
 */
function headingsWith(fragments, role, context = {}) {
  const layers = selectLayers({
    core: memoryCore(),
    firstParty: [],
    installed: [memoryPackage("pack-c", fragments)],
    user: memoryUser([]),
    plexus: {
      host: "orca",
      runtime: "claude-code",
      plugins: [],
      packages: ["pack-c"],
    },
  });
  const { text } = assembleRole({
    resolution: resolveLayers(layers),
    core: memoryCore(),
    role,
    profile: null,
    footer: /** @type {any} */ (FOOTER)[role],
    ...context,
  });
  return parseResource(text).sections.map((s) => s.heading);
}

test("behaviour:FRAG-COND-1 a fragment with job_types loads only for a job of one of those types", () => {
  const f = [
    {
      stem: "t",
      roles: ["worker"],
      job_types: ["ticket", "alert"],
      text: "## Typed\n\nT.\n",
    },
  ];
  assert.ok(headingsWith(f, "worker", { jobType: "ticket" }).includes("Typed"));
  assert.ok(headingsWith(f, "worker", { jobType: "alert" }).includes("Typed"));
  assert.ok(!headingsWith(f, "worker", { jobType: "fyi" }).includes("Typed"));
});

test("behaviour:FRAG-COND-2 a fragment with modes loads only for a run in one of those modes", () => {
  const f = [
    {
      stem: "m",
      roles: ["worker"],
      modes: ["interactive"],
      text: "## Moded\n\nM.\n",
    },
  ];
  assert.ok(
    headingsWith(f, "worker", { mode: "interactive" }).includes("Moded"),
  );
  assert.ok(!headingsWith(f, "worker", { mode: "standard" }).includes("Moded"));
});

test("behaviour:FRAG-COND-3 conditions combine with roles and with each other by AND", () => {
  const f = [
    {
      stem: "both",
      roles: ["worker"],
      job_types: ["ticket"],
      modes: ["standard"],
      text: "## Both\n\nB.\n",
    },
  ];
  const has = (/** @type {string} */ role, /** @type {any} */ ctx) =>
    headingsWith(f, role, ctx).includes("Both");
  assert.equal(has("worker", { jobType: "ticket", mode: "standard" }), true);
  assert.equal(has("worker", { jobType: "ticket", mode: "yolo" }), false);
  assert.equal(has("worker", { jobType: "fyi", mode: "standard" }), false);
  // Right type and mode, but the role is not listed.
  assert.equal(has("poll", { jobType: "ticket", mode: "standard" }), false);
});

test("behaviour:FRAG-COND-4 without a job or run, a fragment that needs one does not load; one without conditions does", () => {
  const f = [
    {
      stem: "j",
      roles: ["worker"],
      job_types: ["ticket"],
      text: "## J\n\nJ.\n",
    },
    { stem: "m", roles: ["worker"], modes: ["standard"], text: "## M\n\nM.\n" },
    { stem: "plain", roles: ["worker"], text: "## Plain\n\nP.\n" },
  ];
  const none = headingsWith(f, "worker");
  assert.ok(!none.includes("J"));
  assert.ok(!none.includes("M"));
  assert.ok(none.includes("Plain"));
  const nulls = headingsWith(f, "worker", { jobType: null, mode: null });
  assert.deepEqual(nulls, none);
});

test("behaviour:FRAG-COND-5 front matter of a custom fragment accepts job_types and modes and refuses unknown ones", async (t) => {
  const { configDir: config } = await createTempFolders(t);
  const dir = path.join(config, "custom", "fragments");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "ok.md"),
    "---\nroles: [worker]\njob_types: [ticket]\nmodes: [yolo, interactive]\n---\n## Ok\n\nOk.\n",
  );
  await fs.writeFile(
    path.join(dir, "bad-mode.md"),
    "---\nroles: [worker]\nmodes: [sideways]\n---\n## Bad\n\nBad.\n",
  );
  await fs.writeFile(
    path.join(dir, "empty.md"),
    "---\nroles: [worker]\njob_types: []\n---\n## Empty\n\nEmpty.\n",
  );
  const layer = await loadUserLayer(config);
  const problems = layer.problems ?? [];
  const ok = layer.fragments?.find((f) => f.stem === "ok");
  assert.deepEqual(ok?.job_types, ["ticket"]);
  assert.deepEqual(ok?.modes, ["yolo", "interactive"]);
  assert.deepEqual(problems.map((p) => p.path).sort(), [
    "custom/fragments/bad-mode.md",
    "custom/fragments/empty.md",
  ]);
});

test("behaviour:FRAG-COND-6 the resolver warns about a job type no layer defines", () => {
  const layers = selectLayers({
    core: memoryCore(),
    firstParty: [],
    installed: [
      memoryPackage("pack-c", [
        {
          stem: "u",
          roles: ["worker"],
          job_types: ["task", "nonesuch"],
          text: "## U\n\nU.\n",
        },
      ]),
    ],
    user: memoryUser([]),
    plexus: {
      host: "orca",
      runtime: "claude-code",
      plugins: [],
      packages: ["pack-c"],
    },
  });
  const warns = resolveLayers(layers).findings.filter(
    (x) => x.rule === "schema fragment",
  );
  assert.equal(warns.length, 1);
  assert.equal(warns[0].severity, "warn");
  assert.match(warns[0].message, /nonesuch/);
});
