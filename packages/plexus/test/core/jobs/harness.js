// Set-up for the job command tests: the write path harness (both folders as
// git repositories, node22 seeded), and `invoke` over the real handler table
// with the job commands wired to the store.

import fs from "node:fs/promises";
import path from "node:path";
import { SETTINGS_DEFAULTS } from "../../../src/core/config/index.js";
import {
  createHandlers,
  createInvoke,
  createTestCredentialSource,
} from "../../../src/core/registry/index.js";
import { createIdGenerator } from "../../helpers/index.js";
import { fakePackages, fakeSupervisor, LOADED } from "../registry/harness.js";
import { openWriteHarness } from "../store/write/harness.js";

/** Bounds every test, so a stuck wait fails instead of hanging. */
export const TEST_TIMEOUT_MS = 60000;
export const OPTS = { timeout: TEST_TIMEOUT_MS };

export const TOKENS = Object.freeze({
  user: "tok-user",
  agent: "tok-agent",
  reviewer: "tok-reviewer",
});

/**
 * @typedef {import("../store/write/harness.js").WriteHarness} WriteHarness
 *
 * @typedef {object} JobsHarness
 * @property {WriteHarness} w
 * @property {Record<string, any>} settings Effective settings the handlers read.
 * @property {(name: string, input: unknown, who?: keyof typeof TOKENS) => Promise<any>} call
 * @property {(name: string, input: unknown, who?: keyof typeof TOKENS) => Promise<any>} ok
 *   Like `call`, but throws unless the call succeeds; resolves with `result`.
 * @property {() => number} rev
 * @property {(sinceSeq?: number) => any[]} events Events after `sinceSeq`, oldest first.
 * @property {() => number} lastSeq
 * @property {(id: string) => Promise<Record<string, any>>} front Front matter of jobs/<id>/job.md.
 * @property {(rel: string, text: string) => Promise<void>} put
 * @property {import("../../../src/core/jobs/index.js").JobsDeps} deps The
 *   jobs deps the handlers use.
 * @property {{ message: string, error: unknown }[]} logged
 * @property {string} agentSession The session of the `agent` token.
 */

/**
 * @param {import("node:test").TestContext} t
 * @param {Record<string, any>} [extra] Further jobs deps (plugins, job types).
 * @returns {Promise<JobsHarness>}
 */
export async function openJobsHarness(t, extra = {}) {
  const w = await openWriteHarness(t);
  /** @type {Record<string, any>} */
  const settings = structuredClone(SETTINGS_DEFAULTS);
  settings.timezone = "UTC";
  const idGen = createIdGenerator({ clock: w.clock, seed: 5000000 });
  const agentSession = idGen.next();
  const reviewerSession = idGen.next();
  const credentials = createTestCredentialSource({
    tokens: new Map([
      [TOKENS.user, { credential: "user" }],
      [
        TOKENS.agent,
        { credential: "agent", session: agentSession, role: "orchestrator" },
      ],
      [
        TOKENS.reviewer,
        { credential: "reviewer", session: reviewerSession, role: "reviewer" },
      ],
    ]),
    sessions: new Map([
      [agentSession, { state: "live" }],
      [reviewerSession, { state: "live" }],
    ]),
  });
  /** @type {{ message: string, error: unknown }[]} */
  const logged = [];
  const deps = {
    store: w.store,
    state: w.state,
    dataDir: w.dataDir,
    clock: w.clock,
    settings: () => settings,
    log: (/** @type {string} */ message, /** @type {unknown} */ error) =>
      logged.push({ message, error }),
    ...extra,
  };
  const handlers = createHandlers({
    registry: LOADED,
    supervisor: fakeSupervisor({}),
    packages: fakePackages(),
    jobs: deps,
  });
  const invoke = createInvoke({
    registry: LOADED,
    credentials,
    handlers,
    state: w.state,
    writePath: w.wp,
    ids: () => idGen.next(),
    log: (message, error) => logged.push({ message, error }),
  });

  /** @type {JobsHarness} */
  const h = {
    w,
    settings,
    deps,
    logged,
    call(name, input, who = "user") {
      return invoke(name, input, { transport: "http", token: TOKENS[who] });
    },
    async ok(name, input, who = "user") {
      const res = await h.call(name, input, who);
      if (!res.ok) {
        throw new Error(
          `${name} failed: ${JSON.stringify(res)} ${JSON.stringify(
            logged.map((l) => l.message),
          )}`,
        );
      }
      return res.result;
    },
    rev: () => w.state.storeRev(),
    events: (sinceSeq = 0) =>
      w
        .all(
          "SELECT seq, type, actor, job, data FROM events WHERE seq > ? ORDER BY seq",
          sinceSeq,
        )
        .map((e) => ({ ...e, data: JSON.parse(e.data) })),
    lastSeq: () =>
      Number(w.all("SELECT COALESCE(MAX(seq), 0) AS n FROM events")[0].n),
    async front(id) {
      const doc = await w.store.load(w.abs(`jobs/${id}/job.md`), "Job card");
      return /** @type {Record<string, any>} */ (doc.doc.frontMatter);
    },
    async put(rel, text) {
      const abs = w.abs(rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, text);
    },
    agentSession,
  };
  return h;
}

/**
 * A job card as a hand-written fixture.
 * @param {object} o
 * @param {string} [o.type]
 * @param {string} o.status
 * @param {string} o.title
 * @param {string} o.rank
 * @param {string[]} [o.labels]
 * @param {string} [o.extra] Further front matter lines.
 */
export function cardText(o) {
  const labels = o.labels ?? [];
  return [
    "---",
    `type: ${o.type ?? "task"}`,
    `status: ${o.status}`,
    `title: ${o.title}`,
    "refs: []",
    `labels: [${labels.join(", ")}]`,
    ...(o.extra ? [o.extra] : []),
    `rank: ${o.rank}`,
    "created: 2027-03-01T09:00:00+00:00",
    "ext: {}",
    "---",
    "## Card",
    "",
    `Tile of ${o.title}`,
    "",
    "## Summary",
    "",
    "## Where I am",
    "",
    "## Next steps",
    "",
    "## Decisions",
    "",
    "## Sessions",
    "",
    "## Log",
    "",
  ].join("\n");
}

/** Front matter lines of a done job. */
export const DONE_EXTRA =
  "outcome: completed\nclosed: 2026-06-01T10:00:00+00:00";
