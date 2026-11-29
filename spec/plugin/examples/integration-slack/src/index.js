// Skeleton: describe and actions.list shown. Mapping in integration.md 7.
import { serve } from "plexus-plugin-sdk";
const todo = () => ({ ok: false, code: "unsupported", reason: "skeleton" });
const str = { type: "string" };
serve({
  describe: { id: "integration-slack", interface: "integration", protocol: 1, version: "0.1.0",
              capabilities: { refs: true, poll: true, actions: true, ref_kinds: ["message"] } },
  async init() { return { ok: true }; },
  refs: { parse: todo, get: todo },
  poll: todo,
  actions: {
    async list() {
      return { ok: true, actions: [
        { name: "message.post", target_schema: { type: "object", required: ["channel"], properties: { channel: str }, additionalProperties: false } },
        { name: "message.reply", target_schema: { type: "object", required: ["channel", "thread_ts"], properties: { channel: str, thread_ts: str }, additionalProperties: false } }
      ] };
    },
    validate: todo, preview: todo, send: todo
  }
});
