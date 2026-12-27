// `ref.parse` and `ref.get`: refs through the integration plugins and the
// `ref_cache` table (api `commands/jobs.md`, plugin `integration.md`).

import { logOf, refKey, timezoneOf } from "../records/jobs.js";
import { isoWithOffset } from "../time/index.js";

/**
 * @typedef {import("../records/jobs.js").JobsDeps} JobsDeps
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {{ system: string, kind: string, id: string, role: string }} Ref
 */

/** Refs one `refs.get` call takes (integration.md). */
const BATCH = 50;

/**
 * Ids of the integration plugins that are ready.
 * @param {JobsDeps} deps
 */
export function integrations(deps) {
  const plugins = deps.plugins;
  if (!plugins) return [];
  return plugins.ids().filter((id) => {
    const info = plugins.info(id);
    return info.interface === "integration" && info.state === "ready";
  });
}

/**
 * The ready integration plugin of a system (plugin id `integration-<system>`).
 * @param {JobsDeps} deps
 * @param {string} system
 * @returns {string | undefined}
 */
export function readyIntegration(deps, system) {
  return integrations(deps).find(
    (id) => id.slice(id.indexOf("-") + 1) === system,
  );
}

/**
 * Calls a plugin; a throw counts as a failure.
 * @param {JobsDeps} deps
 * @param {string} id
 * @param {string} method
 * @param {Record<string, unknown>} params
 * @returns {Promise<Record<string, any>>}
 */
export async function call(deps, id, method, params) {
  try {
    const res = await /** @type {any} */ (deps.plugins).call(
      id,
      method,
      params,
    );
    return res && typeof res === "object" ? res : { ok: false, code: "failed" };
  } catch (err) {
    return { ok: false, code: err instanceof Error ? err.message : "failed" };
  }
}

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function refParse(deps) {
  return async (args) => {
    /** @type {Map<string, Ref>} */
    const found = new Map();
    for (const id of integrations(deps)) {
      const res = await call(deps, id, "refs.parse", { text: args.text });
      if (!res.ok) {
        logOf(deps, `ref.parse: plugin ${id} failed: ${res.code ?? "failed"}`);
        continue;
      }
      for (const r of res.refs ?? []) {
        if (!found.has(refKey(r))) {
          found.set(refKey(r), {
            system: r.system,
            kind: r.kind,
            id: r.id,
            role: "related",
          });
        }
      }
    }
    return { refs: [...found.values()] };
  };
}

/**
 * @typedef {object} CacheRow
 * @property {string | null} title
 * @property {string | null} state
 * @property {string | null} url
 * @property {string | null} parent JSON of a ref.
 * @property {string | null} attention
 * @property {string | null} detail JSON of the integration's extra fields.
 * @property {number} fetched_at
 * @property {string | null} error
 */

/**
 * @param {JobsDeps} deps
 * @returns {Handler}
 */
function refGet(deps) {
  return async (args) => {
    const db = deps.state.db;
    const get = db.prepare("SELECT * FROM ref_cache WHERE key = ?");
    const items = /** @type {Ref[]} */ (args.refs).map((ref) => ({
      ref,
      key: refKey(ref),
      row: /** @type {CacheRow | undefined} */ (
        /** @type {unknown} */ (get.get(refKey(ref)))
      ),
      /** @type {string | null} */
      error: null,
    }));
    const now = deps.clock.nowMs();
    // A ref's system is the plugin name: plugin id `integration-<system>`.
    const ready = new Map(
      integrations(deps).map((id) => [id.slice(id.indexOf("-") + 1), id]),
    );
    /** @type {Map<string, typeof items>} */
    const bySystem = new Map();
    for (const item of items) {
      if (
        !args.refresh &&
        item.row &&
        item.row.error === null &&
        item.row.fetched_at !== 0
      ) {
        continue;
      }
      bySystem.set(item.ref.system, [
        ...(bySystem.get(item.ref.system) ?? []),
        item,
      ]);
    }
    /** @type {{ key: string, ref: Ref, row: CacheRow }[]} */
    const fresh = [];
    for (const [system, list] of bySystem) {
      const plugin = ready.get(system);
      if (!plugin) {
        for (const item of list) item.error = `no ready integration ${system}`;
        continue;
      }
      for (let i = 0; i < list.length; i += BATCH) {
        const batch = list.slice(i, i + BATCH);
        const res = await call(deps, plugin, "refs.get", {
          refs: batch.map(({ ref }) => ({
            system: ref.system,
            kind: ref.kind,
            id: ref.id,
          })),
        });
        batch.forEach((item, n) => {
          const info = res.ok ? res.items?.[n] : null;
          if (!info?.ok) {
            item.error = String(info?.code ?? res.code ?? "failed");
            return;
          }
          const attention = info.attention;
          item.row = {
            title: info.title ?? null,
            state: info.state ?? null,
            url: info.url ?? item.row?.url ?? null,
            parent: info.parent ? JSON.stringify(info.parent) : null,
            attention:
              typeof attention === "string"
                ? attention
                : (attention?.reason ?? null),
            detail:
              info.detail && typeof info.detail === "object"
                ? JSON.stringify(info.detail)
                : null,
            fetched_at: now,
            error: null,
          };
          fresh.push({ key: item.key, ref: item.ref, row: item.row });
        });
      }
    }
    if (fresh.length > 0) {
      await deps.state.writeTransaction((tx) => {
        const put = tx.db.prepare(
          `INSERT INTO ref_cache (key, system, kind, ref_id, title, state, url, parent, attention, detail, fetched_at, error)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
           ON CONFLICT (key) DO UPDATE SET title = excluded.title, state = excluded.state,
             url = excluded.url, parent = excluded.parent, attention = excluded.attention,
             detail = excluded.detail, fetched_at = excluded.fetched_at, error = NULL`,
        );
        for (const { key, ref, row } of fresh) {
          put.run(
            key,
            ref.system,
            ref.kind,
            ref.id,
            row.title,
            row.state,
            row.url,
            row.parent,
            row.attention,
            row.detail,
            row.fetched_at,
          );
        }
      });
    }
    const tz = timezoneOf(deps);
    return {
      items: items.map(({ ref, row, error }) => {
        const parent = row?.parent ? JSON.parse(row.parent) : null;
        return {
          ref,
          title: row?.title ?? null,
          state: row?.state ?? null,
          url: row?.url ?? null,
          parent: parent && {
            system: parent.system,
            kind: parent.kind,
            id: parent.id,
            role: parent.role ?? "related",
          },
          attention: row?.attention ?? null,
          detail: row?.detail ? JSON.parse(row.detail) : null,
          fetched:
            row && row.fetched_at !== 0
              ? isoWithOffset(row.fetched_at, tz)
              : null,
          error,
        };
      }),
    };
  };
}

/**
 * @param {JobsDeps} deps
 * @returns {Record<string, Handler>}
 */
export function createRefCommands(deps) {
  return { "ref.parse": refParse(deps), "ref.get": refGet(deps) };
}
