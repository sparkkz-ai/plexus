import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendEvent } from "../../../src/core/events/index.js";
import {
  createCoreRenderers,
  createRenderRunner,
} from "../../../src/core/render/index.js";
import { createDocumentStore } from "../../../src/core/store/documents/index.js";
import { openStateDb } from "../../../src/core/store/state/index.js";
import {
  createClock,
  createIdGenerator,
  createTempFolders,
} from "../../helpers/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SPEC_EXAMPLES = path.resolve(
  __dirname,
  "../../../../../spec/data/examples",
);

/** Session ids whose short forms are the ones in the node22 examples. */
export const ORCH_SESSION = "01JQ8M2Z7VK3R9TX5B3QZ1A9GF";
export const WORKER_SESSION = "01JQ9C4RXT2M8B5K7Q2N4H6CDE";

/**
 * @typedef {object} CardHarness
 * @property {import("../../../src/core/store/state/index.js").StateDb} state
 * @property {ReturnType<typeof createDocumentStore>} store
 * @property {ReturnType<typeof createRenderRunner>} runner
 * @property {ReturnType<typeof createCoreRenderers>} renderers
 * @property {ReturnType<typeof createClock>} clock
 * @property {{ dataDir: string, configDir: string, rootDir: string }} folders
 * @property {(rel: string) => string} abs Path below the data folder, `/`-separated.
 * @property {(rel: string) => Promise<string | null>} read
 * @property {(rel: string, text: string) => Promise<void>} put
 * @property {(ev: Record<string, unknown>) => Promise<import("../../../src/core/events/index.js").EventRecord>} event
 * @property {(sql: string, ...args: any[]) => Promise<void>} exec
 * @property {() => Promise<void>} reopen
 */

/**
 * State database, document store and a render runner with every core
 * renderer, in temporary folders.
 * @param {import("node:test").TestContext} t
 * @param {{ timezone?: string, start?: string }} [options]
 * @returns {Promise<CardHarness>}
 */
export async function openCardHarness(t, options = {}) {
  const timezone = options.timezone ?? "UTC";
  const folders = await createTempFolders();
  const clock = createClock(options.start ?? "2027-03-03T10:02:00.000Z");
  const idGenerator = createIdGenerator({ clock });
  const dbPath = path.join(folders.dataDir, ".plexus", "state.db");

  /** @type {CardHarness} */
  const h = /** @type {any} */ ({ clock, folders });
  h.abs = (rel) => path.join(folders.dataDir, ...rel.split("/"));

  const open = () => {
    h.state = openStateDb({ dbPath, clock, idGenerator });
    h.store = createDocumentStore({
      dataDir: folders.dataDir,
      configDir: folders.configDir,
      clock,
    });
    h.renderers = createCoreRenderers({
      state: h.state,
      store: h.store,
      dataDir: folders.dataDir,
      timezone,
    });
    h.runner = createRenderRunner({
      state: h.state,
      renderers: h.renderers.list,
    });
  };
  open();

  h.read = async (rel) => {
    try {
      return await fs.readFile(h.abs(rel), "utf8");
    } catch (err) {
      if (/** @type {any} */ (err)?.code === "ENOENT") return null;
      throw err;
    }
  };
  h.put = async (rel, text) => {
    await fs.mkdir(path.dirname(h.abs(rel)), { recursive: true });
    await fs.writeFile(h.abs(rel), text);
  };
  h.event = (ev) =>
    h.state.writeTransaction((tx) =>
      appendEvent(tx, /** @type {any} */ ({ actor: "user", ...ev })),
    );
  h.exec = async (sql, ...args) => {
    await h.state.writeTransaction((tx) => {
      tx.db.prepare(sql).run(...args);
    });
  };
  h.reopen = async () => {
    await h.state.close();
    open();
  };
  let closed = false;
  t.after(async () => {
    if (closed) return;
    closed = true;
    await h.state.close();
    await folders.cleanup();
  });
  return h;
}

/** @param {string} rel Path below spec/data/examples. */
export function example(rel) {
  return fs.readFile(path.join(SPEC_EXAMPLES, ...rel.split("/")), "utf8");
}

/**
 * Replaces one section body of a document text (test fixture use only).
 * @param {string} text
 * @param {string} name
 * @param {string} body
 */
export function withSection(text, name, body) {
  const re = new RegExp(`(## ${name}\\n)([\\s\\S]*?)(?=\\n## |$)`);
  const content = body === "" ? "" : `\n${body}\n`;
  return text.replace(re, (_, head) => `${head}${content}`);
}

/**
 * The entry lines of one section of a document text.
 * @param {string | null} text
 * @param {string} name
 * @returns {string[]}
 */
export function sectionLines(text, name) {
  if (text === null) return [];
  const re = new RegExp(`## ${name}\\n([\\s\\S]*?)(?=\\n## |$)`);
  const m = re.exec(text);
  if (!m) return [];
  return m[1].split("\n").filter((l) => l.startsWith("- "));
}

/**
 * Inserts a `sessions` row.
 * @param {CardHarness} h
 * @param {{ id: string, role: string, job?: string | null, run?: string | null, name: string, host?: string, state: string, created: string, started?: string | null, ended?: string | null }} s
 */
export async function insertSession(h, s) {
  const ms = (/** @type {string | null | undefined} */ v) =>
    v ? Date.parse(v) : null;
  await h.exec(
    `INSERT INTO sessions (id, role, job, run, name, host, runtime, report_to, credential, token_sha256, state, created_at, started_at, ended_at)
     VALUES (?, ?, ?, ?, ?, ?, 'fake', 'user', 'agent', ?, ?, ?, ?, ?)`,
    s.id,
    s.role,
    s.job ?? null,
    s.run ?? null,
    s.name,
    s.host ?? "orca",
    s.id.padEnd(64, "0").slice(0, 64).toLowerCase(),
    s.state,
    ms(s.created),
    ms(s.started ?? s.created),
    ms(s.ended),
  );
}
