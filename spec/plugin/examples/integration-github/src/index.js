// Skeleton only: shows the shape of the plugin, not a complete implementation.
import { serve } from "plexus-plugin-sdk";

let cfg, token;
const PR_URL = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/(\d+)/g;
const SHORT = /\b([\w.-]+\/[\w.-]+)#(\d+)\b/g;

serve({
  describe: {
    id: "integration-github", interface: "integration", protocol: 1, version: "1.0.0",
    capabilities: { refs: true, poll: true, actions: true, ref_kinds: ["pr", "issue"], poll_min_interval_s: 60 },
    timeouts: { poll: 120000, "actions.send": 300000 },
    max_concurrency: 2
  },

  async init({ config, secrets }, ctx) {
    cfg = config; token = secrets.github_token;
    try {
      const r = await gh(ctx, "GET", "/user");
      if (r.status === 401) return { ok: false, code: "unauthorized", reason: "token rejected" };
    } catch { /* network down: stay ready (integration.md 1) */ }
    return { ok: true };
  },

  refs: {
    async parse({ text }) { /* PR_URL and SHORT, canonical id "<o>/<r>#<n>" */ return { refs: [] }; },
    async get({ refs }, ctx) { /* GET /repos/{o}/{r}/pulls/{n} or /issues/{n}; map state (integration.md 5) */ return { items: [] }; }
  },

  async poll({ config, cursor, jobs }, ctx) {
    const since = cursor ? JSON.parse(cursor).since : null;
    const now = new Date().toISOString();
    if (!since) {
      // First poll: set members only, no events (integration.md PL2).
      return { items: [], cursor: JSON.stringify({ since: now }), sets: { review_requested: [], assigned: [] } };
    }
    // search review-requested:<me>, author:<me>, assignee:<me> updated >= since - 2 min; tracked refs from jobs
    return { items: [], cursor: JSON.stringify({ since: now }), sets: { review_requested: [], assigned: [] } };
  },

  actions: {
    async list() {
      return { actions: [
        { name: "pr.create", target_schema: obj(["repo", "head", "base"]) },
        { name: "comment", target_schema: { ...obj(["repo", "number"]), properties: { repo: { type: "string" }, number: { type: "integer" } } } },
        { name: "review", target_schema: obj(["repo", "number", "event"]) },
        { name: "push", target_schema: obj(["repo", "branch", "worktree"], ["head"]), content_schema: { const: "" }, timeout_ms: 300000 },
        { name: "pr.merge", target_schema: obj(["repo", "number", "base", "head_sha"], ["method", "delete_branch"]), content_schema: { const: "" } },
        { name: "ci.rerun", target_schema: obj(["repo", "run_id", "branch"]) }
      ] };
    },
    async validate(draft, ctx) {
      if (draft.action === "push") return validatePush(draft, ctx); // sets target.head (integration.md 5.1)
      // pr.merge: open, base and head unchanged, mergeable clean, checks passed (integration.md 5.2)
      // ci.rerun: the run exists, is on target.branch, has finished and did not succeed (integration.md 5.3)
      return { ok: true };
    },
    async preview(draft, ctx) { return { preview: { title: draft.action, target_label: draft.target.repo } }; },
    async send(action, ctx) {
      // Must send action.content exactly; never --force or "+" refspecs for push.
      return { ok: false, code: "unsupported", reason: "skeleton" };
    }
  }
});

function obj(required, optional = []) {
  const properties = Object.fromEntries([...required, ...optional].map(k => [k, { type: "string" }]));
  return { type: "object", required, properties, additionalProperties: false };
}
async function gh(ctx, method, path, body) {
  return ctx.http(cfg.api_url + path, { method, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" },
                                        body: body && JSON.stringify(body) });
}
async function validatePush(draft, ctx) {
  const { worktree, branch } = draft.target;
  const head = (await ctx.exec(["git", "-C", worktree, "rev-parse", "HEAD"])).stdout.trim();
  const cur = (await ctx.exec(["git", "-C", worktree, "branch", "--show-current"])).stdout.trim();
  if (cur !== branch) return { ok: false, code: "invalid", reason: `worktree is on ${cur}`, field: "/target/branch" };
  if (draft.target.head && draft.target.head !== head) return { ok: false, code: "conflict", reason: "HEAD moved since the draft" };
  // remote URL names repo; not default branch; fast-forward check
  return { ok: true, target: { ...draft.target, head } };
}
