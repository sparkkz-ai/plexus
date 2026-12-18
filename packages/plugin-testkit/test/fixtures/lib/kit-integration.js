// An integration plugin built with plexus-plugin-sdk for the I tests. Every
// request goes through ctx.http, so in replay mode it comes from http.json.
// `broken` names the one I test the plugin should fail.
import { serve } from "plexus-plugin-sdk";
import { firstError } from "../../../src/schemas.js";

const API = "https://kit.invalid/api";

/**
 * @param {string} method @param {any} params
 * @returns {any}
 */
function check(method, params) {
  const err = firstError(`integration.schema.json#/$defs/${method}`, params);
  return err
    ? { ok: false, code: "invalid", reason: err.message, field: err.field }
    : null;
}

/** @param {any} res */
function rateLimited(res, broken) {
  /** @type {any} */
  const out = { ok: false, code: "rate_limited", reason: "slow down" };
  if (broken !== "i5") {
    out.retry_after_s = Number(res.headers.get("retry-after") ?? 60);
  }
  return out;
}

/** @param {string} [broken] */
export function runIntegration(broken) {
  let validations = 0;
  serve({
    describe: {
      id: "integration-kit",
      interface: "integration",
      version: "0.1.0",
      capabilities: {
        refs: true,
        poll: true,
        actions: true,
        watch: true,
        ref_kinds: ["item"],
      },
    },
    /** @param {any} p @param {any} ctx */
    async init(p, ctx) {
      try {
        const res = await ctx.http(`${API}/me`, {
          headers: { authorization: `Bearer ${p.secrets?.kit_token ?? ""}` },
        });
        if (res.status === 401 && broken !== "i11") {
          return { ok: false, code: "unauthorized", reason: "token refused" };
        }
      } catch {
        // Unreachable at start-up: still start (integration.md 1).
      }
      return { ok: true };
    },
    refs: {
      /** @param {any} p */
      async parse(p) {
        const bad = check("refsParseParams", p);
        if (bad) return bad;
        const seen = new Set();
        const refs = [];
        for (const m of p.text.matchAll(/KIT-(\d+)/g)) {
          if (seen.has(m[0]) && broken !== "i1") continue;
          seen.add(m[0]);
          refs.push({ system: "kit", kind: "item", id: m[0] });
        }
        return { refs: refs.slice(0, 100) };
      },
      /** @param {any} p @param {any} ctx */
      async get(p, ctx) {
        const bad = check("refsGetParams", p);
        if (bad) return bad;
        const items = [];
        for (const ref of p.refs) {
          const res = await ctx.http(`${API}/items/${ref.id}`);
          if (res.status === 429) return rateLimited(res, broken);
          if (res.status === 404) {
            items.push({ ref, ok: false, code: "not_found" });
            continue;
          }
          const body = await res.json();
          items.push({
            ref,
            ok: true,
            title: body.title,
            state: "open",
            url: `https://kit.invalid/items/${ref.id}`,
          });
        }
        if (broken === "i2") items.reverse();
        return { items };
      },
      /** @param {any} p */
      async watch(p) {
        const bad = check("refsWatchParams", p);
        if (bad) return bad;
        const max = p.max ?? 200;
        const found = ["KIT-2", "KIT-3", "KIT-4"].map((id) => ({
          ref: { system: "kit", kind: "item", id },
          ok: true,
          title: id,
          state: "open",
          url: `https://kit.invalid/items/${id}`,
        }));
        const items = found.slice(0, broken === "i12" ? found.length : max);
        return { items, complete: items.length === found.length };
      },
    },
    /** @param {any} p @param {any} ctx */
    async poll(p, ctx) {
      const bad = check("pollParams", p);
      if (bad) return bad;
      const res = await ctx.http(`${API}/updates?since=${p.cursor ?? "start"}`);
      if (res.status === 429) return rateLimited(res, broken);
      const body = await res.json();
      const items = body.items.map((/** @type {any} */ it) => {
        /** @type {any} */
        const item = {
          key: broken === "i4" ? `${it.id}@${p.cursor ?? "start"}` : it.id,
          kind: "item",
          title: it.title,
          url: `https://kit.invalid/items/${it.id}`,
          updated: it.updated,
        };
        if (it.event && (p.cursor !== null || broken === "i3")) {
          item.event = it.event;
        }
        return item;
      });
      return { items, cursor: body.cursor };
    },
    actions: {
      async list() {
        return {
          actions: [
            {
              name: "comment",
              target_schema:
                broken === "i6"
                  ? { type: "objekt" }
                  : {
                      type: "object",
                      required: ["item"],
                      additionalProperties: false,
                      properties: { item: { type: "string" } },
                    },
            },
          ],
        };
      },
      /** @param {any} p @param {any} ctx */
      async validate(p, ctx) {
        const bad = check("draft", p);
        if (bad) return bad;
        if (typeof p.target.item !== "string") {
          return {
            ok: false,
            code: "invalid",
            reason: "item is required",
            field: broken === "i7" ? "/target" : "/target/item",
          };
        }
        const item = p.target.item.toUpperCase();
        if (broken === "i8") {
          await ctx.http(`${API}/items/${item}/check`, { method: "POST" });
        }
        const res = await ctx.http(`${API}/items/${item}`);
        if (res.status === 404) {
          return {
            ok: false,
            code: "invalid",
            reason: `${item} does not exist`,
            field: "/target/item",
          };
        }
        /** @type {any} */
        const target = { item };
        if (broken === "i9") target.check = ++validations;
        return { target };
      },
      /** @param {any} p @param {any} ctx */
      async preview(p, ctx) {
        const bad = check("draft", p);
        if (bad) return bad;
        const res = await ctx.http(`${API}/items/${p.target.item}`);
        const body = await res.json();
        return {
          preview: {
            title: `Comment on ${p.target.item}`,
            target_label: `${p.target.item}: ${body.title}`,
          },
        };
      },
      /** @param {any} p @param {any} ctx */
      async send(p, ctx) {
        const bad = check("sendParams", p);
        if (bad) return bad;
        const text =
          broken === "i10" ? `${p.content}\n-- sent by kit` : p.content;
        const res = await ctx.http(`${API}/items/${p.target.item}/comments`, {
          method: "POST",
          body: JSON.stringify({ body: text }),
        });
        const body = await res.json();
        return { url: body.url, external_id: body.id };
      },
    },
  });
}
