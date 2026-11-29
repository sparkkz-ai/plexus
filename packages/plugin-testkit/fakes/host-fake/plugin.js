// host-fake (contract-tests.md section 6): host name `fake`. Sessions live in
// memory; with config `run: true`, spawn runs `runtime.argv` with `env`.
import fs from "node:fs";
import path from "node:path";
import { invalid, isObject, runFake } from "../lib/fake.js";

const HOST = "fake";

/**
 * @typedef {{ref: any, env: Record<string, string>, running: boolean, pid?: number}} Session
 */

/** @type {Map<string, Session>} */
const sessions = new Map();
/** @type {Set<string>} */
const branches = new Set();

/** Session ids name files in the plugin folder. */
const SAFE_ID = /^(?!\.{1,2}$)[A-Za-z0-9._-]{1,200}$/;

/** @param {any} ref */
const notFound = (ref) => ({
  ok: false,
  code: "not_found",
  reason: `no session ${ref?.id}`,
});

runFake({
  id: "host-fake",
  interface: "host",
  capabilities: {
    spawn: "cli",
    wake: "live",
    completion_push: false,
    runtime_launch: "argv",
    runtimes: ["fake"],
  },
  absent: (group, caps) => caps[group] === "none",
  methods: {
    spawn: {
      params: "host.schema.json#/$defs/spawnParams",
      group: "spawn",
      run(p, state, ctx) {
        const { placement } = p;
        if (!SAFE_ID.test(p.session)) {
          return invalid({
            reason: "session must be a plain id",
            field: "/session",
          });
        }
        /** @type {Record<string, unknown>} */
        const ref = { host: HOST, id: p.session, name: p.name };
        let cwd = placement.path;
        if (placement.kind === "new_worktree") {
          const key = `${placement.repo}\n${placement.branch}`;
          if (branches.has(key)) {
            return invalid({
              reason: `branch ${placement.branch} already exists`,
              field: "/placement/branch",
            });
          }
          branches.add(key);
          // The folder is not created; with `run: true` the process would
          // exit at once. v1 tests use `folder` placements.
          cwd = path.join(placement.root, p.name);
          ref.worktree = cwd;
        }
        // calls.jsonl records spawn and whoami params with env.PLEXUS_TOKEN
        // in plain text. That is allowed for this test fake only (SCR-024); a
        // real host plugin must never write a session token to disk or logs
        // (host.md §2.1, plugin README §3.7).
        /** @type {Record<string, string>} */
        const env = { ...(p.runtime.env ?? {}), ...p.env };
        /** @type {Session} */
        const session = { ref, env, running: true };
        sessions.set(p.session, session);
        if (state.config.run === true) {
          if (!Array.isArray(p.runtime.argv) || p.runtime.argv.length === 0) {
            sessions.delete(p.session);
            return invalid({
              reason: "run is set but runtime.argv is empty",
              field: "/runtime/argv",
            });
          }
          // Not awaited: the session runs until its process exits.
          ctx
            .exec(p.runtime.argv, { cwd, env })
            .catch(() => {})
            .finally(() => {
              session.running = false;
            });
        }
        return { ref };
      },
    },
    send: {
      params: "host.schema.json#/$defs/sendParams",
      group: "wake",
      run(p, state) {
        const session = sessions.get(p.ref.id);
        if (!session) return notFound(p.ref);
        appendTo(state, session, p.text);
        return { ok: true };
      },
    },
    release: {
      params: "host.schema.json#/$defs/releaseParams",
      run(p, state) {
        const session = sessions.get(p.ref.id);
        if (!session) return notFound(p.ref);
        const listed = isObject(state.config.children)
          ? state.config.children[p.ref.id]
          : undefined;
        const live = (Array.isArray(listed) ? listed : []).filter(
          (/** @type {string} */ id) => sessions.get(id)?.running !== false,
        );
        if (p.children === "keep" && live.length > 0) {
          return {
            ok: false,
            code: "refused",
            reason: `${p.ref.id} has live children ${live.join(", ")}`,
          };
        }
        session.running = false;
        return { ok: true };
      },
    },
    list: {
      run() {
        return {
          sessions: [...sessions.values()].map((s) => ({
            ref: s.ref,
            liveness: s.running ? "running" : "exited",
          })),
        };
      },
    },
    whoami: {
      params: "host.schema.json#/$defs/whoamiParams",
      // Matches by env only: ctx.exec does not expose the child's pid.
      run(p) {
        const wanted = Object.entries(p.env);
        if (wanted.length === 0) return notFound({ id: "(empty env)" });
        for (const s of sessions.values()) {
          if (wanted.every(([k, v]) => s.env[k] === v)) return { ref: s.ref };
        }
        return notFound({ id: "(env)" });
      },
    },
  },
});

/**
 * `send`: the text goes to `<plugin_dir>/sessions/<id>.inbox`, one per line.
 * @param {import("../lib/fake.js").FakeState} state @param {Session} session @param {string} text
 */
function appendTo(state, session, text) {
  const dir = path.join(/** @type {string} */ (state.pluginDir), "sessions");
  fs.mkdirSync(dir, { recursive: true });
  fs.appendFileSync(path.join(dir, `${session.ref.id}.inbox`), `${text}\n`);
}
