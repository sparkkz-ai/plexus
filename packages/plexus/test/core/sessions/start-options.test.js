// The host's own start options: which value a session gets, what is refused,
// and that spawn receives them.
import assert from "node:assert/strict";
import test from "node:test";
import {
  checkStartOptions,
  resolveStartOptions,
  startValues,
} from "../../../src/core/sessions/start-options.ts";
import { OPTS, openSessionsHarness } from "./harness.js";

const OPTIONS = [
  {
    id: "surface",
    label: "Open as",
    choices: [
      { id: "chat", label: "Chat" },
      { id: "terminal", label: "Terminal" },
    ],
    default: "chat",
  },
];
const SAVED = {
  fake: {
    defaults: { surface: "terminal" },
    projects: { build: { surface: "chat" }, old: { surface: "hologram" } },
  },
};

test("iter:HOST-OPTIONS-4 a project's value comes before the user's, and the user's before the host's; a value the host dropped is passed over", () => {
  const at = (/** @type {any} */ saved, /** @type {string} */ project) => {
    const [o] = resolveStartOptions(OPTIONS, saved, "fake", project);
    return [o.value, o.from];
  };
  assert.deepEqual(at(undefined, "build"), ["chat", "host"]);
  assert.deepEqual(at(SAVED, "other"), ["terminal", "user"]);
  assert.deepEqual(at(SAVED, "build"), ["chat", "project"]);
  assert.deepEqual(at(SAVED, "old"), ["terminal", "user"]);
  const resolved = resolveStartOptions(OPTIONS, SAVED, "fake");
  assert.deepEqual(startValues(resolved, { surface: "chat" }), {
    surface: "chat",
  });
});

test("iter:HOST-OPTIONS-5 an option or value the host does not offer is invalid; null is allowed", () => {
  checkStartOptions(OPTIONS, { surface: null });
  assert.throws(() => checkStartOptions(OPTIONS, { surface: "x" }), {
    code: "invalid",
  });
  assert.throws(() => checkStartOptions(undefined, { surface: "chat" }), {
    code: "invalid",
  });
});

test(
  "iter:HOST-OPTIONS-6 session.start gives the host a value for each of its options, and says when the user started it",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t, {
      host: { start_options: OPTIONS },
    });
    const orch = await h.orchestrator();
    const args = { role: "worker", job: "node22" };
    await h.ok("session.start", {
      ...args,
      run: await h.plannedRun(),
      options: { surface: "terminal" },
    });
    let [spawn] = h.plugins.params("spawn").slice(-1);
    assert.deepEqual(spawn.options, { surface: "terminal" });
    assert.equal(spawn.foreground, true);
    await h.ok(
      "session.start",
      { ...args, run: await h.plannedRun() },
      orch.token,
    );
    [spawn] = h.plugins.params("spawn").slice(-1);
    assert.deepEqual(spawn.options, { surface: "chat" });
    assert.equal(spawn.foreground, undefined);
    const bad = await h.call("session.start", {
      ...args,
      run: await h.plannedRun(),
      options: { surface: "x" },
    });
    assert.equal(bad.error.code, "invalid");
  },
);
