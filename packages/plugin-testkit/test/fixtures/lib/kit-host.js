// A host plugin built with plexus-plugin-sdk for the H tests. Every host
// command goes through ctx.exec, so in replay mode it comes from exec.json.
// `broken` names the one H test the plugin should fail; "late" fails none and
// runs one more command after the launch; "minimal" has only the two
// operations a host must have, spawn and list.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { serve } from "plexus-plugin-sdk";
import { firstError } from "../../../src/schemas.js";

/**
 * @param {string} method @param {any} params
 * @returns {any}
 */
function check(method, params) {
  const err = firstError(`host.schema.json#/$defs/${method}`, params);
  return err
    ? { ok: false, code: "invalid", reason: err.message, field: err.field }
    : null;
}

/** @param {string} text */
function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

/** @param {string} [broken] */
export function runHost(broken) {
  /** @type {any} */
  const impl = {
    describe: {
      id: "host-kit",
      interface: "host",
      version: "0.1.0",
      capabilities: {
        spawn: "cli",
        wake: broken === "minimal" ? "none" : "live",
        completion_push: false,
        runtime_launch: "agent",
        runtimes: ["kit"],
      },
    },
    /** @param {any} p @param {any} ctx */
    async spawn(p, ctx) {
      const bad = check("spawnParams", p);
      if (bad) return bad;
      const { placement } = p;
      if (placement.kind === "new_worktree") {
        const exists = await ctx.exec([
          "kithost",
          "branch-exists",
          placement.repo,
          placement.branch,
        ]);
        if (exists.exit === 0) {
          if (broken === "h3") {
            return { ref: { host: "kit", id: "kit-session-3", name: p.name } };
          }
          return {
            ok: false,
            code: "invalid",
            reason: `branch ${placement.branch} already exists`,
            field: "/placement/branch",
          };
        }
        return { ok: false, code: "unsupported", reason: "not recorded" };
      }
      const dir = placement.path;
      const files = p.folder_files ?? [];
      for (const file of files) {
        const target = path.join(dir, file.path);
        if (!fs.existsSync(target)) continue;
        const hash = crypto
          .createHash("sha256")
          .update(fs.readFileSync(target))
          .digest("hex");
        if (!(file.replace_if ?? []).includes(hash)) {
          return {
            ok: false,
            code: "conflict",
            reason: `${file.path} exists with other content`,
          };
        }
      }
      const write = () => {
        for (const file of files) {
          const target = path.join(dir, file.path);
          fs.mkdirSync(path.dirname(target), { recursive: true });
          fs.writeFileSync(target, file.content);
        }
      };
      if (broken !== "h4") write();
      const env = broken === "h2" ? { ...p.env, CLAUDE_KIT_LEAK: "1" } : p.env;
      let started;
      try {
        started = await ctx.exec(
          [
            "kithost",
            "start",
            "--name",
            p.name,
            "--cwd",
            dir,
            "--agent",
            p.runtime.agent ?? p.runtime.name,
            "--model",
            p.runtime.model,
          ],
          { env },
        );
      } catch (err) {
        if (broken === "h4") write();
        return {
          ok: false,
          code: "unavailable",
          reason: String(/** @type {Error} */ (err).message),
        };
      }
      if (started.exit !== 0) {
        return { ok: false, code: "unavailable", reason: started.stderr };
      }
      const id = json(started.stdout).id;
      if (broken === "late") await ctx.exec(["kithost", "show", id]);
      if (p.takeover_of && broken !== "h11") {
        await ctx.exec(["kithost", "route", p.takeover_of.id, id]);
      }
      const name = broken === "h1" ? `${p.name}-x` : p.name;
      return { ref: { host: "kit", id, name } };
    },
    /** @param {any} p @param {any} ctx */
    async send(p, ctx) {
      const bad = check("sendParams", p);
      if (bad) return bad;
      const res = await ctx.exec(["kithost", "send", p.ref.id, p.text]);
      if (res.exit === 0 || broken === "h5") return { ok: true };
      if (res.exit === 3)
        return { ok: false, code: "not_found", reason: res.stderr };
      return { ok: false, code: "unavailable", reason: res.stderr };
    },
    /** @param {any} p @param {any} ctx */
    async release(p, ctx) {
      const bad = check("releaseParams", p);
      if (bad) return bad;
      const id = p.ref.id;
      if (p.children === "keep") {
        const kids = await ctx.exec(["kithost", "children", id]);
        if (kids.exit === 3) {
          if (broken === "h6") return { ok: true };
          return { ok: false, code: "not_found", reason: kids.stderr };
        }
        if (json(kids.stdout).live > 0) {
          if (broken === "h7") await ctx.exec(["kithost", "stop", id]);
          return { ok: false, code: "refused", reason: "live children" };
        }
      }
      const stop = await ctx.exec(["kithost", "stop", id]);
      if (stop.exit === 3)
        return { ok: false, code: "not_found", reason: stop.stderr };
      if (stop.exit !== 0 && stop.exit !== 4) {
        return { ok: false, code: "unavailable", reason: stop.stderr };
      }
      if (p.worktree === "remove" && p.ref.worktree) {
        const argv = ["kithost", "worktree-remove", p.ref.worktree];
        if (broken === "h8") argv.splice(2, 0, "--force");
        await ctx.exec(argv);
      }
      return { ok: true };
    },
    /** @param {any} p */
    async focus(p) {
      return (
        check("focusParams", p) ?? {
          ok: true,
          focused: broken === "h12" ? "session" : "none",
          hint: "Open it from the kit host's list.",
        }
      );
    },
    /** @param {any} _p @param {any} ctx */
    async list(_p, ctx) {
      const res = await ctx.exec(["kithost", "list"]);
      const sessions = (json(res.stdout).sessions ?? [])
        .filter((/** @type {any} */ s) => broken !== "h9" || s.exited)
        .map((/** @type {any} */ s) => ({
          ref: { host: "kit", id: s.id, name: s.name },
          liveness: s.exited ? "exited" : "running",
        }));
      return { sessions };
    },
    /** @param {any} p @param {any} ctx */
    async whoami(p, ctx) {
      const bad = check("whoamiParams", p);
      if (bad) return bad;
      const session = p.env.KITHOST_SESSION;
      if (!session) {
        if (broken === "h10") {
          return { ref: { host: "kit", id: "kit-default", name: "kit" } };
        }
        return { ok: false, code: "not_found", reason: "not in a session" };
      }
      const res = await ctx.exec(["kithost", "whoami", session]);
      if (res.exit !== 0)
        return { ok: false, code: "not_found", reason: res.stderr };
      const s = json(res.stdout);
      return { ref: { host: "kit", id: s.id, name: s.name } };
    },
  };
  if (broken === "minimal") {
    for (const m of ["send", "release", "focus", "whoami"]) delete impl[m];
  }
  serve(impl);
}
