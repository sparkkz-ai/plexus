// A well-behaved integration plugin built with plexus-plugin-sdk.
import { serve } from "plexus-plugin-sdk";

/** @param {string} field @param {string} reason */
function invalid(field, reason) {
  return { ok: false, code: "invalid", reason, field };
}

/** @param {unknown} value */
function isRef(value) {
  const ref = /** @type {any} */ (value);
  return (
    ref !== null &&
    typeof ref === "object" &&
    typeof ref.system === "string" &&
    typeof ref.kind === "string" &&
    typeof ref.id === "string"
  );
}

serve({
  describe: {
    id: "integration-good",
    interface: "integration",
    protocol: 1,
    version: "0.1.0",
    capabilities: { refs: true, poll: false, actions: false },
    max_concurrency: 2,
  },
  async init() {
    return { ok: true };
  },
  refs: {
    /** @param {any} params */
    async parse(params) {
      if (typeof params.text !== "string") {
        return invalid("/text", "text must be a string");
      }
      const seen = new Set();
      const refs = [];
      for (const match of params.text.matchAll(/GOOD-(\d+)/g)) {
        if (seen.has(match[1])) continue;
        seen.add(match[1]);
        refs.push({ system: "good", kind: "item", id: match[1] });
      }
      return { refs: refs.slice(0, 100) };
    },
    /** @param {any} params @param {any} ctx */
    async get(params, ctx) {
      if (!Array.isArray(params.refs) || !params.refs.every(isRef)) {
        return invalid("/refs", "refs must be a list of refs");
      }
      const items = [];
      for (const ref of params.refs) {
        const res = await ctx.http(
          `https://good.invalid/items/${encodeURIComponent(ref.id)}`,
        );
        if (res.status === 404) {
          items.push({ ref, ok: false, code: "not_found" });
          continue;
        }
        const body = await res.json();
        items.push({
          ref,
          ok: true,
          title: String(body.title),
          state: "open",
          url: `https://good.invalid/items/${encodeURIComponent(ref.id)}`,
        });
      }
      return { items };
    },
  },
});
