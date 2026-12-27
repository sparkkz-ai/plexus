// What a quick session may do: read, and nothing that changes a working copy.

import assert from "node:assert/strict";
import test from "node:test";
import { corePolicy } from "../../../src/core/permissions/policy.js";

test("iter:ASK-6 a quick session gets no write allow and is refused the usual git writes and rm, also when work is direct", () => {
  const github = {
    id: "integration-github",
    agent_policy: [
      {
        action: { shell: ["git", "push"] },
        effect: "deny",
        unless_direct: "push",
      },
    ],
  };
  const direct = new Set(["github/push"]);
  const effect = (/** @type {string} */ role, /** @type {string[]} */ shell) =>
    corePolicy(role, [github], [], {}, direct).find(
      (r) => JSON.stringify(r.action.shell) === JSON.stringify(shell),
    )?.effect;
  assert.equal(effect("worker", ["git", "push"]), "allow");
  for (const shell of [
    ["git", "push"],
    ["git", "commit"],
    ["git", "checkout"],
    ["git", "reset"],
    ["rm"],
  ]) {
    assert.equal(effect("quick", shell), "deny", shell.join(" "));
  }
  assert.equal(effect("worker", ["git", "commit"]), undefined);
  assert.deepEqual(
    corePolicy("quick").filter((r) => r.effect === "allow"),
    [],
  );
});
