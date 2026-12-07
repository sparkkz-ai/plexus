// Unit tests for the pure rules of Settings > Send policy and Credentials,
// and of command links (ux/settings.md section 1, ux/README.md section 2.1,
// plan DB-7a).

import assert from "node:assert/strict";
import test from "node:test";
import {
  commandFields,
  confirmLines,
  doneRoute,
  linkArgs,
  linkRefusal,
  loosening,
  needsReviewer,
  parseRule,
  policyArgs,
  ruleConfirmLine,
  ruleExpired,
  ruleLoosens,
  TRUST,
  withRule,
} from "../../../src/dashboard/shell/assets/settings-data.js";

/**
 * An outlet's policy as `policy.show` returns it.
 * @param {Record<string, unknown>} fields
 * @returns {any}
 */
const outlet = (fields = {}) => ({
  outlet: "github",
  mode: "ask",
  actions: {},
  reviewer: null,
  chat_approval: false,
  ...fields,
});

test("plan:DB-7a-1 each mode's trust text is the design's security table", () => {
  assert.equal(TRUST.ask, "Only the user credential, which no agent holds");
  assert.equal(
    TRUST.review,
    "That agent's judgement. It reads the action's content, so content written to mislead it can get an action approved",
  );
  assert.equal(
    TRUST.auto,
    "The drafting agent, within the integration's target schema",
  );
  assert.equal(
    TRUST.chat,
    "The agent's report of what the user said; a misled agent can claim words that were never said",
  );
});

test("plan:DB-7a-2 loosening lists moves away from ask and chat approval turned on; moves towards ask list nothing", () => {
  const actions = ["pr.create", "comment"];
  assert.deepEqual(loosening(outlet(), outlet({ mode: "auto" }), actions), [
    { outlet: "github", action: null, to: "auto" },
  ]);
  assert.deepEqual(
    loosening(
      outlet(),
      outlet({ actions: { comment: "review" }, chat_approval: true }),
      actions,
    ),
    [
      { outlet: "github", action: "comment", to: "review" },
      { outlet: "github", action: null, to: "chat" },
    ],
  );
  // Towards ask, or within loosened modes, needs no confirm.
  assert.deepEqual(
    loosening(outlet({ mode: "auto" }), outlet({ mode: "ask" }), actions),
    [],
  );
  assert.deepEqual(
    loosening(
      outlet({ mode: "auto", actions: { comment: "review" } }),
      outlet({ mode: "auto", actions: { comment: "auto" } }),
      actions,
    ),
    [],
  );
  assert.deepEqual(
    loosening(
      outlet({ chat_approval: true }),
      outlet({ chat_approval: false }),
      actions,
    ),
    [],
  );
  // An action that had its own ask and now inherits the outlet's auto.
  assert.deepEqual(
    loosening(
      outlet({ mode: "auto", actions: { comment: "ask" } }),
      outlet({ mode: "auto", actions: {} }),
      actions,
    ),
    [{ outlet: "github", action: "comment", to: "auto" }],
  );
});

test("plan:DB-7a-3 the confirm quotes the trust text and names the outlet and action", () => {
  const lines = confirmLines([
    { outlet: "github", action: null, to: "auto" },
    { outlet: "github", action: "push", to: "review" },
    { outlet: "slack", action: null, to: "chat" },
  ]);
  assert.deepEqual(lines, [
    `Outlet github: ask to auto. It trusts: ${TRUST.auto}.`,
    `Outlet github, action push: ask to review. It trusts: ${TRUST.review}.`,
    `Outlet slack: chat approval on. It trusts: ${TRUST.chat}.`,
  ]);
});

test("plan:DB-7a-4 review needs a reviewer on the outlet or on any action", () => {
  assert.equal(needsReviewer(outlet({ mode: "review" })), true);
  assert.equal(needsReviewer(outlet({ actions: { push: "review" } })), true);
  assert.equal(
    needsReviewer(outlet({ mode: "review", reviewer: "code-reviewer" })),
    false,
  );
  assert.equal(needsReviewer(outlet({ mode: "auto" })), false);
});

test("plan:DB-7a-5 policy.set sends the outlet's fields and only the changed action overrides, null for inherit", () => {
  const before = outlet({ actions: { comment: "auto", push: "review" } });
  const draft = outlet({
    mode: "review",
    reviewer: "code-reviewer",
    actions: { comment: "auto", "pr.create": "ask" },
  });
  assert.deepEqual(policyArgs(before, draft), {
    outlet: "github",
    mode: "review",
    actions: { push: null, "pr.create": "ask" },
    reviewer: "code-reviewer",
    chat_approval: false,
  });
});

const SECRET_SET = {
  name: "secret.set",
  effect: "user",
  summary: "Store a secret value in the OS secret store.",
  args: {
    type: "object",
    properties: {
      name: { type: "string" },
      value: { type: "string" },
    },
    required: ["name", "value"],
  },
};

const BACKUP = {
  name: "backup.create",
  effect: "user",
  summary: "Write git bundles.",
  args: {
    type: "object",
    properties: {
      dir: { type: "string" },
      no_attachments: { type: "boolean" },
    },
    required: ["dir"],
  },
};

test("plan:DB-7a-6 a command link's form comes from the input schema and the query; a secret value never comes from the link", () => {
  assert.deepEqual(
    commandFields(SECRET_SET, { name: "github_token", value: "leak" }),
    [
      {
        name: "name",
        kind: "text",
        required: true,
        options: [],
        value: "github_token",
      },
      {
        name: "value",
        kind: "password",
        required: true,
        options: [],
        value: "",
      },
    ],
  );
  assert.deepEqual(
    commandFields(BACKUP, { dir: "/Volumes/Backup", no_attachments: "true" }),
    [
      {
        name: "dir",
        kind: "text",
        required: true,
        options: [],
        value: "/Volumes/Backup",
      },
      {
        name: "no_attachments",
        kind: "checkbox",
        required: false,
        options: [],
        value: true,
      },
    ],
  );
  const other = {
    name: "auth.rotate",
    effect: "user",
    summary: "",
    args: {
      type: "object",
      properties: {
        credential: { enum: ["agent", "user"] },
        paths: { type: "array" },
        n: { type: "integer" },
      },
      required: ["credential"],
    },
  };
  assert.deepEqual(commandFields(other, {}), [
    {
      name: "credential",
      kind: "select",
      required: true,
      options: ["agent", "user"],
      value: "",
    },
    { name: "paths", kind: "json", required: false, options: [], value: "" },
    { name: "n", kind: "number", required: false, options: [], value: "" },
  ]);
});

test("plan:DB-7a-7 a command link's values become args; empty optional fields are left out and missing required ones named", () => {
  const fields = commandFields(BACKUP, {});
  assert.deepEqual(linkArgs(fields, { dir: "/b", no_attachments: false }), {
    args: { dir: "/b", no_attachments: false },
    missing: [],
  });
  assert.deepEqual(linkArgs(fields, { dir: "", no_attachments: true }), {
    args: { no_attachments: true },
    missing: ["dir"],
  });
  const json = [
    { name: "paths", kind: "json", required: true, options: [], value: "" },
    { name: "n", kind: "number", required: false, options: [], value: "" },
  ];
  assert.deepEqual(linkArgs(json, { paths: '["a"]', n: "3" }), {
    args: { paths: ["a"], n: 3 },
    missing: [],
  });
  assert.throws(() => linkArgs(json, { paths: "[", n: "" }), /paths/);
});

test("plan:DB-7a-8 a link for a command whose effect is not user is refused; a missing command is not found", () => {
  assert.equal(linkRefusal(SECRET_SET), null);
  assert.equal(
    linkRefusal({ ...SECRET_SET, effect: "read" }),
    "This command does not need a link.",
  );
  assert.equal(linkRefusal(undefined), "Not found");
});

test("plan:DB-7a-9 after a command link runs, the view links to the screen where the change shows", () => {
  assert.equal(doneRoute("policy.set").hash, "#/settings/policy");
  assert.equal(doneRoute("secret.set").hash, "#/settings/credentials");
  assert.equal(doneRoute("auth.rotate").hash, "#/settings/credentials");
  assert.equal(doneRoute("package.add").hash, "#/settings/plugins");
  assert.equal(doneRoute("backup.create").hash, "#/settings/backup");
  assert.equal(doneRoute("storage.compactHistory").hash, "#/settings/storage");
  assert.equal(doneRoute("config.applyProposal").hash, "#/settings/proposals");
  assert.equal(doneRoute("outbox.retry").hash, "#/outbox");
  assert.equal(doneRoute("server.restart").hash, "#/board");
});

test("behaviour:AUTO-WHEN-ui-1 a rule is expired only when until is before now", () => {
  const now = new Date("2026-12-07T00:00:00Z");
  const rule = { name: "r", action: "push" };
  assert.equal(ruleExpired(rule, now), false);
  assert.equal(
    ruleExpired({ ...rule, until: "2026-12-08T00:00:00Z" }, now),
    false,
  );
  assert.equal(
    ruleExpired({ ...rule, until: "2026-12-06T00:00:00Z" }, now),
    true,
  );
});

test("behaviour:AUTO-WHEN-ui-2 parseRule checks JSON, name, uniqueness and action, and keeps other fields as typed", () => {
  const actions = ["push", "pr.create"];
  const text = JSON.stringify({
    name: "a",
    action: "push",
    require: ["plexus_worktree"],
  });
  assert.deepEqual(parseRule(text, actions, ["b"]), {
    rule: { name: "a", action: "push", require: ["plexus_worktree"] },
  });
  assert.match(/** @type {any} */ (parseRule("{", actions, [])).error, /JSON/);
  assert.match(
    /** @type {any} */ (parseRule("[]", actions, [])).error,
    /object/,
  );
  assert.match(
    /** @type {any} */ (parseRule('{"action":"push"}', actions, [])).error,
    /name/,
  );
  assert.match(
    /** @type {any} */ (parseRule(text, actions, ["a"])).error,
    /already/,
  );
  assert.match(
    /** @type {any} */ (parseRule('{"name":"a","action":"merge"}', actions, []))
      .error,
    /action must be one of: push, pr.create/,
  );
});

test("behaviour:AUTO-WHEN-ui-3 withRule adds, replaces and removes by index and leaves the input unchanged", () => {
  const a = { name: "a", action: "push" };
  const b = { name: "b", action: "push" };
  const list = [a, b];
  assert.deepEqual(
    withRule(list, null, { name: "c", action: "push" }).map((r) => r.name),
    ["a", "b", "c"],
  );
  assert.deepEqual(
    withRule(list, 0, { name: "z", action: "push" }).map((r) => r.name),
    ["z", "b"],
  );
  assert.deepEqual(withRule(list, 0, null), [b]);
  assert.equal(list.length, 2);
});

test("behaviour:AUTO-WHEN-confirm-1 a new rule loosens; an edit loosens unless it only narrows or renames", () => {
  const base = {
    name: "a",
    action: "push",
    target: { repo: ["example-org/*"] },
    jobs: ["j*"],
    until: "2030-01-01T00:00:00Z",
    require: ["plexus_worktree"],
  };
  assert.equal(ruleLoosens(null, base), true);
  assert.equal(ruleLoosens(base, { ...base, name: "b" }), false);
  assert.equal(
    ruleLoosens(base, { ...base, until: "2029-01-01T00:00:00Z" }),
    false,
  );
  assert.equal(
    ruleLoosens(base, {
      ...base,
      require: ["plexus_worktree", "pushed_by_job"],
    }),
    false,
  );
  assert.equal(ruleLoosens(base, { ...base, action: "comment" }), true);
  assert.equal(ruleLoosens(base, { ...base, target: {} }), true);
  assert.equal(ruleLoosens(base, { ...base, jobs: undefined }), true);
  assert.equal(
    ruleLoosens(base, { ...base, until: "2031-01-01T00:00:00Z" }),
    true,
  );
  assert.equal(ruleLoosens(base, { ...base, until: undefined }), true);
  assert.equal(ruleLoosens(base, { ...base, require: [] }), true);
  assert.equal(
    ruleLoosens({ name: "a", action: "push" }, { name: "a", action: "push" }),
    false,
  );
});

test("behaviour:AUTO-WHEN-confirm-2 the rule confirm line names the outlet, action and rule and quotes the auto trust text", () => {
  assert.equal(
    ruleConfirmLine("github", { name: "own", action: "push" }),
    `Outlet github, action push: rule own sends without approval. It trusts: ${TRUST.auto}.`,
  );
});
