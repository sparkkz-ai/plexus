// Which group of the Sessions screen each session and run is in.

import assert from "node:assert/strict";
import test from "node:test";
import {
  ageText,
  type Data,
  firstLine,
  orchestratorOf,
  type Run,
  type Session,
  sessionRows,
  spanText,
} from "../../../../dashboard/src/sessions/model.ts";

const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  role: "worker",
  job: null,
  run: null,
  name: id,
  host: "host-fake",
  cwd: null,
  model: null,
  state: "live",
  parent: null,
  done_at: null,
  started: "2026-01-01T08:00:00Z",
  lease: null,
  unacked: 0,
  delivery_overdue: false,
  ...over,
});
const run = (job: string, id: string, over: Partial<Run> = {}): Run => ({
  job,
  run: id,
  status: "running",
  tier: "default",
  mode: "standard",
  session: null,
  created: "2026-01-01T07:00:00Z",
  started: "2026-01-01T08:00:00Z",
  ended: null,
  ...over,
});
const data = (over: Partial<Data> = {}): Data => ({
  sessions: [],
  leases: [],
  runs: [],
  cards: new Map(),
  needs: [],
  messages: new Map(),
  overdueAfter: "15m",
  ...over,
});
const keys = (rows: ReturnType<typeof sessionRows>) =>
  Object.fromEntries(
    Object.entries(rows).map(([id, list]) => [id, list.map((r) => r.key)]),
  );

test("iter:SESSIONS-UI-1 workers sit under the job orchestrator that started them, questions apart, and the orchestrator in neither", () => {
  const orch = session("o", { role: "orchestrator", lease: "orchestrator" });
  const rows = sessionRows(
    data({
      leases: [orch],
      sessions: [
        orch,
        session("alone", { job: "b", run: "1" }),
        session("kid", { job: "a", run: "2", parent: "head" }),
        session("head", { role: "job_orchestrator", job: "a" }),
        session("q", { role: "quick", job: "a" }),
      ],
    }),
  );
  assert.deepEqual(keys(rows), {
    need: [],
    work: ["alone", "head", "kid"],
    ask: ["q"],
    done: [],
  });
  assert.deepEqual(
    rows.work.map((r) => r.kid),
    [false, false, true],
  );
});

test("iter:SESSIONS-UI-2 a session needs the user when it asks, is lost before its report, or has not read its mail", () => {
  const rows = sessionRows(
    data({
      sessions: [
        session("asks", { job: "a", run: "1" }),
        session("lost", { job: "a", run: "2", state: "lost" }),
        session("told", { job: "a", run: "3", state: "lost" }),
        session("deaf", { job: "a", run: "4", delivery_overdue: true }),
        session("old", { role: "orchestrator", state: "lost" }),
      ],
      runs: [
        run("a", "1", { mode: "interactive" }),
        run("a", "3", { status: "done", ended: "2026-01-01T09:00:00Z" }),
      ],
      needs: [{ kind: "question", id: "m1", text: "x" }],
      messages: new Map([
        [
          "m1",
          // biome-ignore lint/suspicious/noExplicitAny: only what the rules read
          { id: "m1", from: "session:asks", subject: "Merge them?" } as any,
        ],
      ]),
    }),
  );
  assert.deepEqual(
    rows.need.map((r) => [r.key, r.kind, r.why, r.overdue]),
    [
      ["asks", "mine", "Asks you: Merge them?", null],
      ["lost", "worker", "Stopped without a report", null],
      [
        "deaf",
        "worker",
        "a message is overdue (not acknowledged for 15 min)",
        "session:deaf",
      ],
    ],
  );
  assert.deepEqual(keys(rows).done, ["a/3"]);
  assert.deepEqual(keys(rows).work, []);
});

test("iter:SESSIONS-UI-3 finished runs are newest first, with the session that is still open; a replaced orchestrator is among them", () => {
  const rows = sessionRows(
    data({
      sessions: [
        session("s", { job: "a", run: "1" }),
        session("old", { role: "orchestrator", state: "superseded" }),
      ],
      runs: [
        run("a", "1", {
          status: "done",
          session: "s",
          ended: "2026-01-01T09:00:00Z",
        }),
        run("a", "2", { status: "failed", ended: "2026-01-01T10:00:00Z" }),
        run("a", "3", { status: "planned" }),
      ],
    }),
  );
  assert.deepEqual(keys(rows).done, ["a/2", "a/1", "old"]);
  assert.equal(rows.done[1].session?.id, "s");
  assert.deepEqual(rows.work, []);
});

test("iter:SESSIONS-UI-4 the orchestrator is the live holder, else one that is starting; a lost holder is neither", () => {
  const lost = session("l", { lease: "orchestrator", state: "lost" });
  const starting = session("n", { role: "orchestrator", state: "starting" });
  assert.deepEqual(orchestratorOf(data({ leases: [lost] })), {
    live: null,
    starting: null,
  });
  assert.equal(
    orchestratorOf(data({ leases: [lost], sessions: [starting] })).starting?.id,
    "n",
  );
});

test("iter:SESSIONS-UI-5 a brief's line is its Goal and a report's its first prose, as plain text", () => {
  const brief =
    "# Brief: a run 1\n\n## Goal\n\nAdd a **retry** queue,\nsee [the issue](https://example.com).\n\n## Context\n\nNone.";
  assert.equal(firstLine(brief, "Goal"), "Add a retry queue, see the issue.");
  assert.equal(firstLine("# Report\n\n- Fixed `x`.\n\nMore."), "Fixed x.");
  assert.equal(firstLine(""), "");
});

test("iter:SESSIONS-UI-6 ages are short and spans are words", () => {
  const at = "2026-01-01T08:00:00Z";
  const later = (min: number) => Date.parse(at) + min * 60_000;
  assert.deepEqual(
    [0, 12, 185, 3000].map((m) => ageText(at, later(m))),
    ["now", "12m", "3h", "2d"],
  );
  assert.deepEqual(
    [0, 18, 60, 300, 3000].map((m) => spanText(m * 60_000)),
    ["less than a minute", "18 min", "1 hour", "5 hours", "2 days"],
  );
});
