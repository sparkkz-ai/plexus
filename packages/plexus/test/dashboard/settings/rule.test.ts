// Unit tests for the auto-send rule form of Settings > Send policy.

import assert from "node:assert/strict";
import test from "node:test";
import {
  conditions,
  draftOf,
  ruleOf,
  ruleProblem,
  sayRule,
  targetFields,
} from "../../../../dashboard/src/settings/rule.ts";
import {
  type AutoRule,
  ruleLoosens,
} from "../../../src/dashboard/shell/assets/settings-data.js";

const schema = (...required: string[]) => ({
  required,
  properties: Object.fromEntries(required.map((k) => [k, {}])),
});
const SCHEMAS = {
  comment: schema("repo", "number"),
  "pr.merge": schema("repo", "number", "base", "head_sha"),
  push: schema("repo", "branch", "worktree"),
};
/** A rule that uses all a rule may hold, some of it not on a new form. */
const FULL = {
  name: "full",
  action: "pr.merge",
  target: { method: ["squash"], repo: ["example-org/a", "example-org/b"] },
  jobs: ["a*", "b"],
  until: "2030-01-01T08:30:00+02:00",
  require: ["pushed_by_job"],
};

test("behaviour:AUTO-WHEN-ui-2 a rule needs a name no other rule has", () => {
  const rule = { name: "a", action: "push" };
  assert.equal(ruleProblem(rule, ["b"]), null);
  assert.match(ruleProblem(rule, ["a"]) ?? "", /already named a/);
  assert.match(ruleProblem({ ...rule, name: "" }, []) ?? "", /needs a name/);
});

test("behaviour:AUTO-WHEN-form-1 the form asks for the action's own limits and conditions, and shows those a rule already has", () => {
  assert.deepEqual(targetFields("pr.merge", null, SCHEMAS), ["repo", "base"]);
  assert.deepEqual(targetFields("push", null, SCHEMAS), ["repo", "branch"]);
  assert.deepEqual(targetFields("unknown", null, SCHEMAS), []);
  assert.deepEqual(targetFields("pr.merge", FULL, SCHEMAS), [
    "repo",
    "base",
    "method",
  ]);
  assert.deepEqual(conditions("push", null), [
    "plexus_worktree",
    "pushed_by_job",
  ]);
  assert.deepEqual(conditions("pr.create", null), ["pushed_by_job"]);
  assert.deepEqual(conditions("pr.merge", null), []);
  assert.deepEqual(conditions("pr.merge", FULL), ["pushed_by_job"]);
});

test("behaviour:AUTO-WHEN-form-2 a rule saved as it was opened is unchanged and does not loosen", () => {
  const rules: AutoRule[] = [
    FULL,
    { name: "bare", action: "push" },
    // Empty lists match nothing; dropping one would match anything.
    { name: "none", action: "push", target: { repo: [] }, jobs: [] },
    { name: "comma", action: "push", target: { branch: ["a,b", "c"] } },
    { name: "empty", action: "gone", target: {}, require: [] },
  ];
  for (const rule of rules) {
    const same = ruleOf(draftOf(rule, ""), rule, SCHEMAS, []);
    assert.deepEqual(same, rule);
    assert.equal(ruleLoosens(rule, same), false);
  }
});

test("behaviour:AUTO-WHEN-form-3 an edit changes only its own part", () => {
  const draft = draftOf(FULL, "");
  const target = { ...draft.target, repo: "example-org/a, example-org/c ," };
  assert.deepEqual(ruleOf({ ...draft, target }, FULL, SCHEMAS, []), {
    ...FULL,
    target: { method: ["squash"], repo: ["example-org/a", "example-org/c"] },
  });
  const { jobs: _, ...anyJob } = FULL;
  assert.deepEqual(ruleOf({ ...draft, jobs: " " }, FULL, SCHEMAS, []), anyJob);
  // Another action keeps the limits it also has.
  assert.deepEqual(
    ruleOf({ ...draft, action: "comment" }, FULL, SCHEMAS, []).target,
    { repo: FULL.target.repo },
  );
});

test("behaviour:AUTO-WHEN-form-4 a new rule holds to the end of its last day and gets a free name", () => {
  const draft = {
    ...draftOf(null, "pr.merge"),
    target: { repo: "example-org/app" },
    until: "2030-01-31",
  };
  const rule = ruleOf(draft, null, SCHEMAS, ["pr-merge-app"]);
  assert.equal(rule.name, "pr-merge-app-2");
  assert.match(rule.until ?? "", /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(
    Date.parse(rule.until ?? ""),
    new Date(2030, 0, 31, 23, 59, 59).getTime(),
  );
  assert.equal(draftOf(rule, "").until, "2030-01-31");
  assert.equal(ruleOf(draftOf(null, "push"), null, SCHEMAS, []).name, "push");
});

test("behaviour:AUTO-WHEN-form-5 the sentence says what the rule lets through", () => {
  const say = (rule: AutoRule) =>
    sayRule(rule, targetFields(rule.action, rule, SCHEMAS));
  assert.equal(
    say({ name: "a", action: "push" }),
    "Commits in any repository on any branch will be pushed without asking you, for any job",
  );
  const until = new Date(2030, 0, 31, 12).toISOString();
  assert.equal(
    say({ ...FULL, until }),
    "Pull requests in example-org/a or example-org/b into any branch with method squash will be merged without asking you, for job a* or b, only if the same job pushed the branch before, until 2030-01-31",
  );
  assert.match(
    say({ ...FULL, jobs: [], target: { method: [], repo: [] } }),
    /in no repository .* for no job/,
  );
});
