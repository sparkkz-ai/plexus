// Yolo runs (behaviour `runs-sessions.md` "Yolo runs", `roles.md`
// "Instructions"; plugin `runtime.md` 4.1): the worker-yolo permission
// profile, the start prompt and folder, the default brief, the environment
// text and the card log lines.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { eventText, usesCardLog } from "../../../src/core/events/index.js";
import { loadLayer, resolveLayers } from "../../../src/core/layers/index.js";
import { BRIEF, OPTS, openSessionsHarness } from "./harness.js";

const CORE = fileURLToPath(new URL("../../../content/", import.meta.url));

/** @param {any} res @param {string} code */
function refused(res, code) {
  assert.equal(res.ok, false, JSON.stringify(res));
  assert.equal(res.error.code, code, JSON.stringify(res));
}

/**
 * Starts a worker of a new run of node22 as the registered orchestrator.
 * @param {any} h
 * @param {Record<string, unknown>} create run.create arguments
 * @param {Record<string, unknown>} [extra] session.start arguments
 */
async function start(h, create, extra = {}) {
  const orch = await h.orchestrator();
  const { run } = await h.ok("run.create", { job: "node22", ...create });
  const res = await h.call(
    "session.start",
    { role: "worker", job: "node22", run, ...extra },
    orch.token,
  );
  return { orch, run, res };
}

test(
  "behaviour:YOLO-02 a worker of a yolo run gets the worker-yolo profile, the worker_yolo prompt and the folder workers-yolo; other runs are unchanged",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { run, res } = await start(h, { mode: "yolo" });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.deepEqual(h.permissionCalls, [
      { runtime: "runtime-fake", role: "worker", profile: "worker-yolo" },
    ]);
    const [spawn] = h.plugins.params("spawn");
    assert.equal(spawn.role, "worker");
    assert.equal(
      spawn.prompt,
      `Run \`plexus role worker --job node22 --run ${run}\`. It describes this session's environment. You have no task: wait for the user's messages in this chat.`,
    );
    const folder = path.resolve(h.w.dataDir, "..", "workers-yolo");
    assert.deepEqual(spawn.placement, { kind: "folder", path: folder });

    const plain = await openSessionsHarness(t);
    for (const mode of ["standard", "interactive"]) {
      const s = await start(plain, { brief: BRIEF, mode });
      assert.equal(s.res.ok, true, JSON.stringify(s.res));
      const last = plain.plugins.params("spawn").at(-1);
      assert.match(last.prompt, /^Run `plexus role worker`, then do the brief/);
      assert.equal(
        last.placement.path,
        path.resolve(plain.w.dataDir, "..", "workers"),
      );
    }
    assert.deepEqual(plain.permissionCalls, [
      { runtime: "runtime-fake", role: "worker" },
      { runtime: "runtime-fake", role: "worker" },
    ]);

    const prompted = await openSessionsHarness(t);
    const p = await start(prompted, { mode: "yolo" }, { prompt: "Fix it." });
    refused(p.res, "invalid");
    assert.equal(prompted.plugins.params("spawn").length, 0);
  },
);

test(
  "behaviour:YOLO-03 run.create with mode yolo and no brief writes the environment brief; without a brief another mode is refused usage",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const { run } = await h.ok("run.create", { job: "node22", mode: "yolo" });
    const brief = await h.w.read(`jobs/node22/runs/${run}/brief.md`);
    assert.match(String(brief), /^---\ntitle: yolo session\n---\n/);
    assert.match(String(brief), /\n## Goal\n\nNone\. This is a yolo session/);
    assert.equal((await h.runJson(run)).mode, "yolo");
    // A given brief is kept: it is a record, and the yolo text never makes
    // it a task.
    const kept = await h.ok("run.create", {
      job: "node22",
      mode: "yolo",
      brief: BRIEF,
    });
    assert.equal(
      await h.w.read(`jobs/node22/runs/${kept.run}/brief.md`),
      BRIEF,
    );
    refused(await h.call("run.create", { job: "node22" }), "usage");
    refused(
      await h.call("run.create", { job: "node22", mode: "interactive" }),
      "usage",
    );
  },
);

test(
  "behaviour:YOLO-04 role.show for a worker of a yolo run is the environment text with the footer Mode: yolo, by session or by job and run",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const core = await loadLayer(CORE);
    /** @type {any} */ (h.sessions).instructions = {
      resolution: resolveLayers([core]),
      core,
      configDir: h.w.configDir,
    };
    const { run, res } = await start(h, { mode: "yolo" });
    assert.equal(res.ok, true, JSON.stringify(res));
    const token = h.plugins.params("spawn").at(-1).env.PLEXUS_TOKEN;

    const own = await h.ok("role.show", { role: "worker" }, token);
    const byRun = await h.ok("role.show", {
      role: "worker",
      job: "node22",
      run,
    });
    for (const shown of [own, byRun]) {
      assert.match(shown.text, /^## Yolo session\n/);
      assert.doesNotMatch(shown.text, /^## Rules$/m, "no Rules");
      assert.doesNotMatch(shown.text, /^# Role: worker$/m, "no role text");
      assert.match(shown.text, /^## Commands$/m, "core/commands is kept");
      assert.match(shown.text, /\nRun: [^\n]+\n/);
      assert.match(shown.text, /\nMode: yolo\n$/);
    }
    assert.ok(own.text.includes(`\nSession: ${res.result.session.id}\n`));
    assert.ok(byRun.text.includes("\nSession: none\n"));

    // A standard run: the Rules first and no Mode line.
    const { run: std } = await h.ok("run.create", {
      job: "node22",
      brief: BRIEF,
    });
    const plain = await h.ok("role.show", {
      role: "worker",
      job: "node22",
      run: std,
    });
    assert.match(plain.text, /^## Rules\n/);
    assert.doesNotMatch(plain.text, /\nMode: /);
    assert.match(plain.text, /\nWork: [^\n]+\n$/);

    refused(await h.call("role.show", { role: "worker", run }), "usage");
    refused(
      await h.call("role.show", { role: "worker", job: "node22", run: "99" }),
      "not_found",
    );
  },
);

test(
  "behaviour:YOLO-05 the card log gets yolo session started and yolo session ended lines; a standard worker's end has none",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const yolo = await start(h, { mode: "yolo" });
    assert.equal(yolo.res.ok, true, JSON.stringify(yolo.res));
    const id = yolo.res.result.session.id;
    await h.ok("session.release", { session: id }, yolo.orch.token);

    const std = await start(h, { brief: BRIEF });
    assert.equal(std.res.ok, true, JSON.stringify(std.res));
    const other = std.res.result.session.id;
    await h.ok("session.release", { session: other }, std.orch.token);

    /** @param {string} session */
    const logged = (session) =>
      h
        .events()
        .filter((e) => e.session === session && usesCardLog(e))
        .map((e) => eventText(e));
    const lines = logged(id);
    assert.ok(
      lines.some((l) =>
        /^yolo session \S+ started \(run \d+\)$/.test(String(l)),
      ),
      JSON.stringify(lines),
    );
    assert.ok(
      lines.some((l) => /^yolo session \S+ ended$/.test(String(l))),
      JSON.stringify(lines),
    );
    const plain = logged(other);
    assert.ok(
      plain.every((l) => !/yolo|ended/.test(String(l))),
      plain.join(),
    );
    assert.ok(plain.some((l) => /started \(worker, run/.test(String(l))));
  },
);

test(
  "behaviour:FRAG-COND-7 role.show loads a fragment with job_types or modes only for a matching job type and run mode",
  OPTS,
  async (t) => {
    const h = await openSessionsHarness(t);
    const core = await loadLayer(CORE);
    const frag = (
      /** @type {string} */ stem,
      /** @type {Record<string, string[]>} */ cond,
    ) => ({
      stem,
      roles: ["worker"],
      ...cond,
      text: `## Frag ${stem}\n\nText.\n`,
      path: `fragments/${stem}.md`,
    });
    const pack = {
      id: "pack-cond",
      type: /** @type {const} */ ("package"),
      version: "1.0.0",
      skills: [],
      fragments: [
        frag("type-hit", { job_types: ["task"] }),
        frag("type-miss", { job_types: ["nonesuch-type"] }),
        frag("mode-hit", { modes: ["interactive"] }),
        frag("mode-miss", { modes: ["yolo"] }),
        frag("plain", {}),
      ],
      overlays: [],
      jobTypes: [],
    };
    /** @type {any} */ (h.sessions).instructions = {
      resolution: resolveLayers([core, pack]),
      core,
      configDir: h.w.configDir,
    };
    const { run } = await h.ok("run.create", {
      job: "node22",
      brief: BRIEF,
      mode: "interactive",
    });
    const shown = await h.ok("role.show", {
      role: "worker",
      job: "node22",
      run,
    });
    const heads = [...shown.text.matchAll(/^## Frag (\S+)$/gm)].map(
      (m) => m[1],
    );
    assert.deepEqual(heads, ["type-hit", "mode-hit", "plain"]);
    // Without a job or run, only the unconditioned fragment loads.
    const bare = await h.ok("role.show", { role: "worker" });
    assert.deepEqual(
      [...bare.text.matchAll(/^## Frag (\S+)$/gm)].map((m) => m[1]),
      ["plain"],
    );
  },
);
