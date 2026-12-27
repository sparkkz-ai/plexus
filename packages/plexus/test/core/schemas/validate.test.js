import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import {
  compileCustomSchema,
  createValidator,
  escapeJsonPointer,
  validate,
} from "../../../src/core/schemas/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../../../");

/**
 * Parse front-matter and body from Markdown text.
 * @param {string} text
 * @returns {[Record<string, unknown>, string]}
 */
function parseFrontMatter(text) {
  const normalised = text.replace(/\r\n/g, "\n");
  if (!normalised.startsWith("---\n")) {
    return [{}, normalised];
  }
  const end = normalised.indexOf("\n---\n", 4);
  if (end === -1) {
    return [{}, normalised];
  }
  const yamlContent = normalised.slice(4, end);
  const body = normalised.slice(end + 5);
  return [YAML.parse(yamlContent) ?? {}, body];
}

test("schema:DS-2-02 data folder examples validate through validate()", () => {
  const dataEx = path.join(REPO_ROOT, "packages/plexus/test/fixtures/examples");
  const configEx = path.join(dataEx, "config-folder");

  // 1. job.md
  const [jobFm] = parseFrontMatter(
    fs.readFileSync(path.join(dataEx, "jobs/node22/job.md"), "utf8"),
  );
  const resJob = validate("job", jobFm);
  assert.strictEqual(resJob.ok, true, JSON.stringify(resJob.errors));
  assert.deepStrictEqual(resJob.errors, []);
  assert.strictEqual(validate("job.schema.json", jobFm).ok, true);

  // 2. charter.md
  const [charterFm] = parseFrontMatter(
    fs.readFileSync(path.join(dataEx, "jobs/node22/charter.md"), "utf8"),
  );
  const resCharter = validate("charter", charterFm);
  assert.strictEqual(resCharter.ok, true, JSON.stringify(resCharter.errors));

  // 3. brief.md
  const [briefFm] = parseFrontMatter(
    fs.readFileSync(path.join(dataEx, "jobs/node22/runs/3/brief.md"), "utf8"),
  );
  const resBrief = validate("brief", briefFm);
  assert.strictEqual(resBrief.ok, true, JSON.stringify(resBrief.errors));

  // 4. report.md
  const [reportFm] = parseFrontMatter(
    fs.readFileSync(path.join(dataEx, "jobs/node22/runs/3/report.md"), "utf8"),
  );
  const resReport = validate("report", reportFm);
  assert.strictEqual(resReport.ok, true, JSON.stringify(resReport.errors));

  // 5. run.json
  const runJson = JSON.parse(
    fs.readFileSync(path.join(dataEx, "jobs/node22/runs/3/run.json"), "utf8"),
  );
  const resRun = validate("run", runJson);
  assert.strictEqual(resRun.ok, true, JSON.stringify(resRun.errors));

  // 6. action snapshot
  const [snapshotFm] = parseFrontMatter(
    fs.readFileSync(
      path.join(dataEx, "actions/2027-03/01JQ9C4RXT5N7Q2M8W0B3D6F9H.md"),
      "utf8",
    ),
  );
  const resSnapshot = validate("action-snapshot", snapshotFm);
  assert.strictEqual(resSnapshot.ok, true, JSON.stringify(resSnapshot.errors));
  assert.strictEqual(validate("actionSnapshot", snapshotFm).ok, true);

  // 7. server.json & server.lock
  const serverJson = JSON.parse(
    fs.readFileSync(path.join(dataEx, "plexus-dir/server.json"), "utf8"),
  );
  const resServerJson = validate("serverJson", serverJson);
  assert.strictEqual(
    resServerJson.ok,
    true,
    JSON.stringify(resServerJson.errors),
  );
  assert.strictEqual(
    validate("server-files.schema.json#/$defs/serverJson", serverJson).ok,
    true,
  );

  const serverLock = JSON.parse(
    fs.readFileSync(path.join(dataEx, "plexus-dir/server.lock"), "utf8"),
  );
  const resServerLock = validate("serverLock", serverLock);
  assert.strictEqual(
    resServerLock.ok,
    true,
    JSON.stringify(resServerLock.errors),
  );
  assert.strictEqual(
    validate("server-files.schema.json#/$defs/serverLock", serverLock).ok,
    true,
  );

  // 8. plexus.yaml
  const plexusYaml = YAML.parse(
    fs.readFileSync(path.join(configEx, "plexus.yaml"), "utf8"),
  );
  assert.strictEqual(validate("plexus.yaml", plexusYaml).ok, true);
  assert.strictEqual(validate("plexus-yaml", plexusYaml).ok, true);
  assert.strictEqual(validate("plexusYaml", plexusYaml).ok, true);

  // 9. settings.yaml & local.yaml
  const settingsYaml = YAML.parse(
    fs.readFileSync(path.join(configEx, "config/settings.yaml"), "utf8"),
  );
  assert.strictEqual(validate("settings", settingsYaml).ok, true);

  const localYaml = YAML.parse(
    fs.readFileSync(path.join(configEx, "config/local.yaml"), "utf8"),
  );
  assert.strictEqual(validate("settings", localYaml).ok, true);

  // 10. location.json
  const locationJson = JSON.parse(
    fs.readFileSync(path.join(configEx, "location.json"), "utf8"),
  );
  assert.strictEqual(validate("locationJson", locationJson).ok, true);
  assert.strictEqual(
    validate("server-files.schema.json#/$defs/locationJson", locationJson).ok,
    true,
  );

  // 11. overlay example
  const [overlayFm] = parseFrontMatter(
    fs.readFileSync(
      path.join(configEx, "custom/overlays/skills/send.md"),
      "utf8",
    ),
  );
  assert.strictEqual(validate("overlay", overlayFm).ok, true);

  // 12. fragments
  const fragmentsDir = path.join(configEx, "custom/fragments");
  for (const f of fs.readdirSync(fragmentsDir)) {
    const [fragFm] = parseFrontMatter(
      fs.readFileSync(path.join(fragmentsDir, f), "utf8"),
    );
    assert.strictEqual(
      validate("fragment", fragFm).ok,
      true,
      `fragment ${f} failed validation`,
    );
  }

  // 13. job-type
  const jobTypeYaml = YAML.parse(
    fs.readFileSync(
      path.join(configEx, "custom/job-types/review.yaml"),
      "utf8",
    ),
  );
  assert.strictEqual(validate("job-type", jobTypeYaml).ok, true);
  assert.strictEqual(validate("jobType", jobTypeYaml).ok, true);

  // 14. design manifest from check-data.mjs
  const designManifest = YAML.parse(`id: example-team-pack
version: 1.2.0
requires: {plexus: ">=1.0 <2"}
plugins: []
skills: [skills/release-notes]
fragments:
  - {file: fragments/review-rules.md, roles: [orchestrator, worker]}
job_types: [job-types/review.yaml]
dashboard:
  - {type: cardRenderer, kind: review, module: ui/review-card.js}
  - {type: action, kind: review, label: "Re-review", command: run.create}
config_schema: config.schema.json
secrets: []`);
  assert.strictEqual(validate("extension-manifest", designManifest).ok, true);
});

test("schema:DS-2-03 plugin extension manifests validate through validate()", () => {
  const pluginExDir = path.join(REPO_ROOT, "packages/plexus/plugins");
  for (const pkgName of fs.readdirSync(pluginExDir)) {
    const manifestPath = path.join(
      pluginExDir,
      pkgName,
      "plexus-extension.yaml",
    );
    if (!fs.existsSync(manifestPath)) {
      continue;
    }
    const manifest = YAML.parse(fs.readFileSync(manifestPath, "utf8"));
    const res = validate("extension-manifest", manifest);
    assert.strictEqual(
      res.ok,
      true,
      `Manifest ${pkgName} failed validation: ${JSON.stringify(res.errors)}`,
    );
    assert.strictEqual(
      validate("extensionManifest", manifest).ok,
      true,
      `Manifest ${pkgName} failed via alias`,
    );
  }
});

test("schema:DS-2-config-01 config.schema.json compiles with compileCustomSchema", () => {
  const pluginExDir = path.join(REPO_ROOT, "packages/plexus/plugins");
  for (const pkgName of fs.readdirSync(pluginExDir)) {
    const configSchemaPath = path.join(
      pluginExDir,
      pkgName,
      "config.schema.json",
    );
    if (!fs.existsSync(configSchemaPath)) {
      continue;
    }
    const configSchema = JSON.parse(fs.readFileSync(configSchemaPath, "utf8"));
    const validator = compileCustomSchema(configSchema);
    assert.strictEqual(
      typeof validator,
      "function",
      `Expected validator function for ${pkgName}`,
    );

    const validator2 = createValidator(configSchema);
    assert.strictEqual(typeof validator2, "function");

    // Validating invalid empty object or invalid type returns structured result
    const res = validator({});
    assert.strictEqual(typeof res.ok, "boolean");
    assert.ok(Array.isArray(res.errors));
  }
});

test("schema:DS-2-overlay-01 overlay and job-type schemas validate", () => {
  const overlaySample = {
    target: { kind: "skill", name: "send" },
    mode: "extend",
    base: {
      version: "1.0.3",
      sha256: `4be0${"0".repeat(60)}`,
    },
    reason: "Add team headers to outgoing email",
  };
  const resOverlay = validate("overlay", overlaySample);
  assert.strictEqual(resOverlay.ok, true, JSON.stringify(resOverlay.errors));

  const jobTypeSample = {
    name: "review",
    title: "Code Review",
    description: "Multi-model code review flow",
    sections: [{ name: "Review Findings", mode: "replace" }],
  };
  const resJobType = validate("job-type", jobTypeSample);
  assert.strictEqual(resJobType.ok, true, JSON.stringify(resJobType.errors));
});

test("schema:DS-2-04 ux schema examples and API CardModel validate through validate()", () => {
  const uxSchemasDir = path.join(
    REPO_ROOT,
    "packages/plexus/src/core/schemas/defs/ux",
  );

  // card-model examples
  const cardModelSchema = JSON.parse(
    fs.readFileSync(path.join(uxSchemasDir, "card-model.schema.json"), "utf8"),
  );
  assert.ok(
    Array.isArray(cardModelSchema.examples),
    "card-model must have examples array",
  );
  for (const [i, ex] of cardModelSchema.examples.entries()) {
    const res = validate("card-model", ex);
    assert.strictEqual(
      res.ok,
      true,
      `card-model example ${i} failed: ${JSON.stringify(res.errors)}`,
    );
    assert.strictEqual(validate("cardModel", ex).ok, true);
  }

  // board-config examples
  const boardConfigSchema = JSON.parse(
    fs.readFileSync(
      path.join(uxSchemasDir, "board-config.schema.json"),
      "utf8",
    ),
  );
  assert.ok(
    Array.isArray(boardConfigSchema.examples),
    "board-config must have examples array",
  );
  for (const [i, ex] of boardConfigSchema.examples.entries()) {
    const res = validate("board-config", ex);
    assert.strictEqual(
      res.ok,
      true,
      `board-config example ${i} failed: ${JSON.stringify(res.errors)}`,
    );
    assert.strictEqual(validate("boardConfig", ex).ok, true);
  }

  // API registry board.show example card
  const reg = JSON.parse(
    fs.readFileSync(
      path.join(REPO_ROOT, "packages/plexus/src/core/registry/registry.json"),
      "utf8",
    ),
  );
  const boardShowCmd = reg.commands.find((c) => c.name === "board.show");
  assert.ok(boardShowCmd, "board.show command must exist in registry");
  const card = boardShowCmd.example.output.columns[0].cards[0];
  const resCard = validate("card-model", card);
  assert.strictEqual(
    resCard.ok,
    true,
    `API board.show card failed validation: ${JSON.stringify(resCard.errors)}`,
  );
});

test("schema:DS-2-05 check-plugin negative cases rejected with correct pointer", () => {
  const spawnMsg = JSON.parse(
    fs.readFileSync(
      path.join(REPO_ROOT, "packages/plexus/test/fixtures/host-spawn.json"),
      "utf8",
    ),
  );

  // 1. spawn with purpose -> rejected, pointer "/purpose"
  const resSpawnPurpose = validate("host.schema.json#/$defs/spawnParams", {
    ...spawnMsg.params,
    purpose: "work",
  });
  assert.strictEqual(resSpawnPurpose.ok, false);
  const errSpawnPurpose = resSpawnPurpose.errors.find(
    (e) => e.pointer === "/purpose",
  );
  assert.ok(
    errSpawnPurpose,
    `Expected error at pointer "/purpose", got: ${JSON.stringify(resSpawnPurpose.errors)}`,
  );
  assert.strictEqual(errSpawnPurpose.path, "/purpose");
  assert.strictEqual(errSpawnPurpose.keyword, "additionalProperties");

  // 2. spawn role job-orchestrator -> rejected, pointer "/role"
  const resSpawnRole = validate("host.schema.json#/$defs/spawnParams", {
    ...spawnMsg.params,
    role: "job-orchestrator",
  });
  assert.strictEqual(resSpawnRole.ok, false);
  const errSpawnRole = resSpawnRole.errors.find((e) => e.pointer === "/role");
  assert.ok(errSpawnRole);
  assert.strictEqual(errSpawnRole.path, "/role");

  // 3. placement new-worktree (kebab-case) -> rejected, pointer "/kind"
  const resPlacementKind = validate("host.schema.json#/$defs/placement", {
    kind: "new-worktree",
    repo: "/r",
    branch: "b",
    root: "/w",
  });
  assert.strictEqual(resPlacementKind.ok, false);
  const errPlacementKind = resPlacementKind.errors.find(
    (e) => e.pointer === "/kind",
  );
  assert.ok(errPlacementKind);
  assert.strictEqual(errPlacementKind.path, "/kind");

  // 4. placement missing branch -> rejected, pointer "/branch"
  const resPlacementBranch = validate("host.schema.json#/$defs/placement", {
    kind: "new_worktree",
    repo: "/r",
  });
  assert.strictEqual(resPlacementBranch.ok, false);
  const errPlacementBranch = resPlacementBranch.errors.find(
    (e) => e.pointer === "/branch",
  );
  assert.ok(errPlacementBranch);
  assert.strictEqual(errPlacementBranch.path, "/branch");
  assert.strictEqual(errPlacementBranch.keyword, "required");

  // 5. launch with purpose -> rejected, pointer "/purpose"
  const resLaunchPurpose = validate("runtime.schema.json#/$defs/launchParams", {
    role: "poll",
    purpose: "poll",
    prompt: "p",
    model: "haiku",
    cwd: "/c",
    interactive: false,
  });
  assert.strictEqual(resLaunchPurpose.ok, false);
  const errLaunchPurpose = resLaunchPurpose.errors.find(
    (e) => e.pointer === "/purpose",
  );
  assert.ok(errLaunchPurpose);
  assert.strictEqual(errLaunchPurpose.path, "/purpose");

  // 6. permissions with purpose -> rejected, pointer "/purpose"
  const resPermPurpose = validate(
    "runtime.schema.json#/$defs/permissionsParams",
    {
      role: "worker",
      purpose: "work",
      policy: [],
      plexus_command: ["plexus"],
      data_dir: "/d",
      config_dir: "/c",
    },
  );
  assert.strictEqual(resPermPurpose.ok, false);
  const errPermPurpose = resPermPurpose.errors.find(
    (e) => e.pointer === "/purpose",
  );
  assert.ok(errPermPurpose);
  assert.strictEqual(errPermPurpose.path, "/purpose");

  // 7. agent_policy allow -> rejected, pointer "/agent_policy/0/effect"
  const resAgentPolicy = validate("extension-manifest.schema.json", {
    id: "p-x",
    version: "1.0.0",
    requires: { plexus: ">=1" },
    agent_policy: [{ action: { write: "jobs/**" }, effect: "allow" }],
  });
  assert.strictEqual(resAgentPolicy.ok, false);
  const errAgentPolicy = resAgentPolicy.errors.find(
    (e) => e.pointer === "/agent_policy/0/effect",
  );
  assert.ok(
    errAgentPolicy,
    `Expected error at pointer "/agent_policy/0/effect", got: ${JSON.stringify(resAgentPolicy.errors)}`,
  );
  assert.strictEqual(errAgentPolicy.path, "/agent_policy/0/effect");

  // 8. fragment role job-orchestrator -> rejected, pointer "/fragments/0/roles/0"
  const resFragRole = validate("extension-manifest.schema.json", {
    id: "p-x",
    version: "1.0.0",
    requires: { plexus: ">=1" },
    fragments: [{ file: "f.md", roles: ["job-orchestrator"] }],
  });
  assert.strictEqual(resFragRole.ok, false);
  const errFragRole = resFragRole.errors.find(
    (e) => e.pointer === "/fragments/0/roles/0",
  );
  assert.ok(
    errFragRole,
    `Expected error at pointer "/fragments/0/roles/0", got: ${JSON.stringify(resFragRole.errors)}`,
  );
  assert.strictEqual(errFragRole.path, "/fragments/0/roles/0");

  // 9. overlay without base -> rejected, pointer "/base"
  const resOverlayBase = validate("overlay.schema.json", {
    target: { kind: "skill", name: "send" },
    mode: "extend",
    reason: "x",
  });
  assert.strictEqual(resOverlayBase.ok, false);
  const errOverlayBase = resOverlayBase.errors.find(
    (e) => e.pointer === "/base",
  );
  assert.ok(errOverlayBase);
  assert.strictEqual(errOverlayBase.path, "/base");
  assert.strictEqual(errOverlayBase.keyword, "required");
});

test("schema:DS-2-06 check-data negative cases rejected with correct pointer", () => {
  const dataEx = path.join(REPO_ROOT, "packages/plexus/test/fixtures/examples");
  const configEx = path.join(dataEx, "config-folder");

  // 1. settings: removed delivery.retry_max rejected -> pointer "/delivery/retry_max"
  const resSettingsRetry = validate("settings", {
    delivery: { retry_max: "15m" },
  });
  assert.strictEqual(resSettingsRetry.ok, false);
  const errRetry = resSettingsRetry.errors.find(
    (e) => e.pointer === "/delivery/retry_max",
  );
  assert.ok(
    errRetry,
    `Expected error at "/delivery/retry_max", got: ${JSON.stringify(resSettingsRetry.errors)}`,
  );
  assert.strictEqual(errRetry.path, "/delivery/retry_max");
  assert.strictEqual(errRetry.keyword, "additionalProperties");

  // 2. plexus.yaml: proposals.protected rejected -> pointer "/proposals/protected"
  const basePlexusYaml = YAML.parse(
    fs.readFileSync(path.join(configEx, "plexus.yaml"), "utf8"),
  );
  const resPlexusProtected = validate("plexus-yaml", {
    ...basePlexusYaml,
    proposals: { protected: "auto" },
  });
  assert.strictEqual(resPlexusProtected.ok, false);
  const errProtected = resPlexusProtected.errors.find(
    (e) => e.pointer === "/proposals/protected",
  );
  assert.ok(
    errProtected,
    `Expected error at "/proposals/protected", got: ${JSON.stringify(resPlexusProtected.errors)}`,
  );
  assert.strictEqual(errProtected.path, "/proposals/protected");

  // 3. server.json without api -> pointer "/api"
  const resServerNoApi = validate("serverJson", {
    version: "1.0.0",
    pid: 1234,
  });
  assert.strictEqual(resServerNoApi.ok, false);
  const errNoApi = resServerNoApi.errors.find((e) => e.pointer === "/api");
  assert.ok(
    errNoApi,
    `Expected error at "/api", got: ${JSON.stringify(resServerNoApi.errors)}`,
  );
  assert.strictEqual(errNoApi.path, "/api");
  assert.strictEqual(errNoApi.keyword, "required");

  // 4. waiting job without waiting_on -> pointer "/waiting_on"
  const [jobFm] = parseFrontMatter(
    fs.readFileSync(path.join(dataEx, "jobs/node22/job.md"), "utf8"),
  );
  /** @type {Record<string, unknown>} */
  const waitingJob = { ...jobFm, status: "waiting" };
  delete waitingJob.waiting_on;
  const resWaiting = validate("job", waitingJob);
  assert.strictEqual(resWaiting.ok, false);
  const errWaiting = resWaiting.errors.find((e) => e.pointer === "/waiting_on");
  assert.ok(
    errWaiting,
    `Expected error at "/waiting_on", got: ${JSON.stringify(resWaiting.errors)}`,
  );
  assert.strictEqual(errWaiting.path, "/waiting_on");
  assert.strictEqual(errWaiting.keyword, "required");

  // 5. done job without outcome -> pointer "/outcome"
  /** @type {Record<string, unknown>} */
  const doneJob = {
    ...jobFm,
    status: "done",
    closed: "2027-03-03T10:41:05+00:00",
  };
  delete doneJob.outcome;
  const resDone = validate("job", doneJob);
  assert.strictEqual(resDone.ok, false);
  const errDone = resDone.errors.find((e) => e.pointer === "/outcome");
  assert.ok(
    errDone,
    `Expected error at "/outcome", got: ${JSON.stringify(resDone.errors)}`,
  );
  assert.strictEqual(errDone.path, "/outcome");
  assert.strictEqual(errDone.keyword, "required");

  // 6. job with two primary refs -> pointer "/refs"
  const twoPrimaryJob = {
    ...jobFm,
    refs: [
      { role: "primary", system: "github", kind: "issue", id: "1" },
      { role: "primary", system: "github", kind: "pr", id: "2" },
    ],
  };
  const resTwoPrimary = validate("job", twoPrimaryJob);
  assert.strictEqual(resTwoPrimary.ok, false);
  const errTwoPrimary = resTwoPrimary.errors.find((e) => e.pointer === "/refs");
  assert.ok(
    errTwoPrimary,
    `Expected error at "/refs", got: ${JSON.stringify(resTwoPrimary.errors)}`,
  );
  assert.strictEqual(errTwoPrimary.path, "/refs");
});

test("schema:DS-2-doctor-01 card status validation failure returns pointer /status", () => {
  const dataEx = path.join(REPO_ROOT, "packages/plexus/test/fixtures/examples");
  const [jobFm] = parseFrontMatter(
    fs.readFileSync(path.join(dataEx, "jobs/node22/job.md"), "utf8"),
  );
  const invalidCard = { ...jobFm, status: "blocked" };
  const res = validate("job", invalidCard);
  assert.strictEqual(res.ok, false);
  const errStatus = res.errors.find((e) => e.pointer === "/status");
  assert.ok(
    errStatus,
    `Expected error at "/status", got: ${JSON.stringify(res.errors)}`,
  );
  assert.strictEqual(errStatus.path, "/status");
  assert.strictEqual(errStatus.keyword, "enum");
});

test("schema:DS-2-07 schema lookup by clean kind name, filename, and full uri with $defs", () => {
  // Filename with defs
  const resProtoReq = validate("protocol.schema.json#/$defs/request", {
    jsonrpc: "2.0",
    id: 1,
    method: "plugin.ping",
    params: {},
  });
  assert.strictEqual(resProtoReq.ok, true, JSON.stringify(resProtoReq.errors));

  // Full URI with defs
  const resFullUri = validate(
    "https://plexus.dev/schemas/plugin/host.schema.json#/$defs/spawnResult",
    {
      ok: true,
      ref: {
        host: "orca",
        id: "ctx_9f13",
        name: "node22-3",
        data: { run: "run_77" },
      },
    },
  );
  assert.strictEqual(resFullUri.ok, true, JSON.stringify(resFullUri.errors));

  // Common mailbox
  const resMailbox = validate(
    "common.schema.json#/$defs/mailbox",
    "role:job_orchestrator:node22",
  );
  assert.strictEqual(resMailbox.ok, true, JSON.stringify(resMailbox.errors));

  const resBadMailbox = validate(
    "common.schema.json#/$defs/mailbox",
    "orchestrator",
  );
  assert.strictEqual(resBadMailbox.ok, false);

  // Plugin overlay by filename with path prefix
  const resOverlayPath = validate("plugin/overlay.schema.json", {
    target: { kind: "skill", name: "send" },
    mode: "extend",
    base: {
      version: "1.0.3",
      sha256: `4be0${"0".repeat(60)}`,
    },
    reason: "test overlay",
  });
  assert.strictEqual(resOverlayPath.ok, true);
});

test("schema:DS-2-08 unknown schema kind throws RangeError naming kind", () => {
  assert.throws(() => validate("unknown-kind-that-does-not-exist", {}), {
    name: "RangeError",
    message: /unknown-kind-that-does-not-exist/,
  });

  const prototypeAndInvalidKinds = [
    "toString",
    "constructor",
    "__proto__",
    "valueOf",
    "hasOwnProperty",
    "toString#/$defs/foo",
    "serverJson#/$defs/serverLock",
  ];

  for (const kind of prototypeAndInvalidKinds) {
    assert.throws(
      () => validate(kind, {}),
      {
        name: "RangeError",
        message: new RegExp(kind.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")),
      },
      `Expected validate("${kind}", {}) to throw RangeError`,
    );
  }
});

test("schema:DS-2-09 compileCustomSchema and createValidator return structured JSON Pointer errors", () => {
  const customSchema = {
    type: "object",
    required: ["target"],
    properties: {
      target: {
        type: "object",
        required: ["number", "repo"],
        properties: {
          number: { type: "integer" },
          repo: { type: "string" },
        },
      },
    },
  };

  const v1 = compileCustomSchema(customSchema);
  const v2 = createValidator(customSchema);

  // Valid value
  const validVal = { target: { number: 412, repo: "org/repo" } };
  assert.deepStrictEqual(v1(validVal), { ok: true, errors: [] });
  assert.deepStrictEqual(v2(validVal), { ok: true, errors: [] });

  // Missing target.number -> error pointer must be "/target/number"
  const missingNumber = { target: { repo: "org/repo" } };
  const resInvalid = v1(missingNumber);
  assert.strictEqual(resInvalid.ok, false);
  const errNum = resInvalid.errors.find((e) => e.pointer === "/target/number");
  assert.ok(
    errNum,
    `Expected error at "/target/number", got: ${JSON.stringify(resInvalid.errors)}`,
  );
  assert.strictEqual(errNum.path, "/target/number");
  assert.strictEqual(errNum.keyword, "required");
  assert.strictEqual(errNum.instancePath, "/target");
});

test("schema:DS-2-10 RFC 6901 JSON Pointer escaping in validation errors", () => {
  assert.strictEqual(escapeJsonPointer("plain"), "plain");
  assert.strictEqual(escapeJsonPointer("a/b"), "a~1b");
  assert.strictEqual(escapeJsonPointer("c~d"), "c~0d");
  assert.strictEqual(escapeJsonPointer("a/b~c"), "a~1b~0c");

  // Schema with special characters in property names
  const specialSchema = {
    type: "object",
    required: ["a/b", "c~d"],
    properties: {
      "a/b": { type: "string" },
      "c~d": { type: "string" },
    },
    additionalProperties: false,
  };

  const validator = compileCustomSchema(specialSchema);

  // Missing required property with slash
  const resMissing = validator({ "c~d": "ok" });
  assert.strictEqual(resMissing.ok, false);
  const errSlash = resMissing.errors.find((e) => e.pointer === "/a~1b");
  assert.ok(
    errSlash,
    `Expected error pointer "/a~1b", got: ${JSON.stringify(resMissing.errors)}`,
  );
  assert.strictEqual(errSlash.path, "/a~1b");

  // Additional property with slash and tilde
  const resAdd = validator({
    "a/b": "ok",
    "c~d": "ok",
    "extra/slash~tilde": true,
  });
  assert.strictEqual(resAdd.ok, false);
  const errAdd = resAdd.errors.find(
    (e) => e.pointer === "/extra~1slash~0tilde",
  );
  assert.ok(
    errAdd,
    `Expected error pointer "/extra~1slash~0tilde", got: ${JSON.stringify(resAdd.errors)}`,
  );
  assert.strictEqual(errAdd.path, "/extra~1slash~0tilde");

  // Empty-string property name under additionalProperties: false produces pointer "/"
  const resEmptyKey = validator({
    "a/b": "ok",
    "c~d": "ok",
    "": 1,
  });
  assert.strictEqual(resEmptyKey.ok, false);
  const errEmptyKey = resEmptyKey.errors.find((e) => e.pointer === "/");
  assert.ok(
    errEmptyKey,
    `Expected error pointer "/", got: ${JSON.stringify(resEmptyKey.errors)}`,
  );
  assert.strictEqual(errEmptyKey.pointer, "/");
  assert.strictEqual(errEmptyKey.path, "/");
  assert.strictEqual(errEmptyKey.keyword, "additionalProperties");
});

test("plan:NO-REVIEWER-7 an older fragment or package that lists the removed role reviewer still validates", () => {
  const roles = ["worker", "reviewer"];
  assert.equal(validate("fragment", { roles }).ok, true);
  const manifest = {
    id: "team-pack",
    version: "1.0.0",
    requires: { plexus: "*" },
    fragments: [{ file: "fragments/a.md", roles }],
    agent_policy: [{ action: { shell: ["gh"] }, effect: "deny", roles }],
  };
  assert.deepEqual(validate("extension-manifest", manifest).errors ?? [], []);
});
