// integration-fake (contract-tests.md section 6): integration name `fake`,
// refs `FAKE-<n>` of kind `item`, poll pages from config, and two actions.
import fs from "node:fs";
import path from "node:path";
import { appendJsonLine, invalid, isObject, runFake } from "../lib/fake.js";

const SYSTEM = "fake";
const KIND = "item";
const SENT_FILE = "sent.jsonl";
const FORBIDDEN = "forbidden";
const REF_PATTERN = /\bFAKE-([0-9]{1,15})\b/g;

/** @param {string} key */
const stringTarget = (key) => ({
  type: "object",
  required: [key],
  additionalProperties: false,
  properties: { [key]: { type: "string", minLength: 1 } },
});

const ACTIONS = Object.freeze([
  {
    name: "note.post",
    summary: "Post a note to a channel",
    target_schema: stringTarget("channel"),
  },
  {
    name: "item.create",
    summary: "Create an item in a project",
    target_schema: stringTarget("project"),
  },
]);

/** @param {string} id */
const url = (id) => `https://fake.invalid/${encodeURIComponent(id)}`;

/** @param {any} draft */
function validateDraft(draft) {
  const def = ACTIONS.find((a) => a.name === draft.action);
  if (!def) {
    return invalid({
      reason: `unknown action ${draft.action}`,
      field: "/action",
    });
  }
  const [key] = def.target_schema.required;
  const value = draft.target?.[key];
  if (typeof value !== "string" || value.length === 0) {
    return invalid({ reason: `${key} is required`, field: `/target/${key}` });
  }
  const extra = Object.keys(draft.target).find((k) => k !== key);
  if (extra !== undefined) {
    return invalid({
      reason: `unknown target field ${extra}`,
      field: `/target/${extra}`,
    });
  }
  if (typeof draft.content !== "string" || draft.content.length > 65536) {
    return invalid({ reason: "content must be a string", field: "/content" });
  }
  if (key === "channel" && value === FORBIDDEN) {
    return invalid({
      reason: `channel ${FORBIDDEN} is refused`,
      field: "/target/channel",
    });
  }
  return null;
}

/** @param {import("../lib/fake.js").FakeState} state */
function sentIds(state) {
  const file = path.join(/** @type {string} */ (state.pluginDir), SENT_FILE);
  if (!fs.existsSync(file)) return new Set();
  const ids = new Set();
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line) continue;
    try {
      ids.add(JSON.parse(line).id);
    } catch {
      // a torn line from a crash; ignore it
    }
  }
  return ids;
}

runFake({
  id: "integration-fake",
  interface: "integration",
  capabilities: {
    refs: true,
    poll: true,
    actions: true,
    watch: true,
    ref_kinds: [KIND],
  },
  absent: (group, caps) => caps[group] === false,
  methods: {
    "refs.parse": {
      params: "integration.schema.json#/$defs/refsParseParams",
      group: "refs",
      run(p) {
        /** @type {string[]} */
        const ids = [];
        for (const m of p.text.matchAll(REF_PATTERN)) {
          const id = `FAKE-${BigInt(m[1])}`;
          if (!ids.includes(id)) ids.push(id);
          if (ids.length === 100) break;
        }
        return { refs: ids.map((id) => ({ system: SYSTEM, kind: KIND, id })) };
      },
    },
    "refs.get": {
      params: "integration.schema.json#/$defs/refsGetParams",
      group: "refs",
      run(p) {
        return {
          items: p.refs.map((/** @type {any} */ ref) =>
            ref.system === SYSTEM &&
            ref.kind === KIND &&
            /^FAKE-[0-9]+$/.test(ref.id)
              ? {
                  ref,
                  ok: true,
                  title: ref.id,
                  state: "open",
                  url: url(ref.id),
                }
              : { ref, ok: false, code: "not_found" },
          ),
        };
      },
    },
    "refs.watch": {
      params: "integration.schema.json#/$defs/refsWatchParams",
      group: "watch",
      run(p) {
        // Three fixed items; `children_of` and `query` select the same set.
        const all = [2, 3, 4].map((n) => `FAKE-${n}`);
        const items = all.slice(0, p.max ?? 200).map((id) => ({
          ref: { system: SYSTEM, kind: KIND, id },
          ok: true,
          title: id,
          state: "open",
          url: url(id),
        }));
        return { items, complete: items.length === all.length };
      },
    },
    poll: {
      params: "integration.schema.json#/$defs/pollParams",
      group: "poll",
      run(p, state) {
        const pages = Array.isArray(state.config.pages)
          ? state.config.pages
          : [];
        const last = p.cursor === null ? -1 : Number(p.cursor);
        if (
          !Number.isInteger(last) ||
          last < -1 ||
          String(last) !== (p.cursor ?? "-1")
        ) {
          return invalid({ reason: "unknown cursor", field: "/cursor" });
        }
        const index = last + 1;
        if (index >= pages.length) return { items: [], cursor: String(last) };
        const page = pages[index];
        const fields = Array.isArray(page)
          ? { items: page }
          : isObject(page)
            ? page
            : {};
        return {
          items: Array.isArray(fields.items) ? fields.items : [],
          cursor: String(index),
          ...(isObject(fields.sets) ? { sets: fields.sets } : {}),
          ...(typeof fields.more === "boolean" ? { more: fields.more } : {}),
        };
      },
    },
    "actions.list": {
      group: "actions",
      run() {
        return { actions: ACTIONS };
      },
    },
    "actions.validate": {
      params: "integration.schema.json#/$defs/draft",
      group: "actions",
      run(p) {
        return validateDraft(p) ?? { ok: true };
      },
    },
    "actions.preview": {
      params: "integration.schema.json#/$defs/draft",
      group: "actions",
      run(p) {
        const bad = validateDraft(p);
        if (bad) return bad;
        const [key] = /** @type {any} */ (
          ACTIONS.find((a) => a.name === p.action)
        ).target_schema.required;
        return {
          preview: {
            title: `${SYSTEM} ${p.action}`,
            target_label: `${key} ${p.target[key]}`,
            lines: String(p.content)
              .split("\n")
              .slice(0, 200)
              .map((l) => l.slice(0, 400)),
          },
        };
      },
    },
    "actions.send": {
      params: "integration.schema.json#/$defs/sendParams",
      group: "actions",
      run(p, state) {
        const bad = validateDraft(p);
        if (bad) return bad;
        if (sentIds(state).has(p.id)) {
          return { url: url(p.id), external_id: p.id, already_existed: true };
        }
        appendJsonLine(state, SENT_FILE, {
          id: p.id,
          action: p.action,
          target: p.target,
          content: p.content,
          ...(p.job === undefined ? {} : { job: p.job }),
        });
        return { url: url(p.id), external_id: p.id };
      },
    },
  },
});
