// Skeleton: describe, refs.parse and actions.list shown. Mapping in integration.md 6.
import { serve } from "plexus-plugin-sdk";
let cfg;
const todo = () => ({ ok: false, code: "unsupported", reason: "skeleton" });
const t = (required, extra = {}) => ({ type: "object", required, additionalProperties: false,
  properties: Object.fromEntries(required.map(k => [k, { type: "string" }])), ...extra });
serve({
  describe: { id: "integration-jira", interface: "integration", protocol: 1, version: "0.1.0",
              capabilities: { refs: true, poll: false, actions: true, ref_kinds: ["issue"] } },
  async init({ config }) { cfg = config; return { ok: true }; },
  refs: {
    async parse({ text }) {
      const keys = new RegExp(`\\b(${cfg.projects.join("|")})-([1-9][0-9]*)\\b`, "g");
      const ids = [...new Set([...text.matchAll(keys)].map(m => `${m[1]}-${m[2]}`))].slice(0, 100);
      return { refs: ids.map(id => ({ system: "jira", kind: "issue", id })) };
    },
    get: todo
  },
  poll: todo,
  actions: {
    async list() {
      return { actions: [
        { name: "comment.add", target_schema: t(["key"]) },
        { name: "issue.transition", target_schema: t(["key", "to"]) },
        { name: "issue.edit", target_schema: t(["key", "field"]) },
        { name: "issue.create", target_schema: { ...t(["project", "type"]), properties: { project: { type: "string" }, type: { type: "string" }, parent: { type: "string" } } } }
      ] };
    },
    validate: todo, preview: todo, send: todo
  }
});
