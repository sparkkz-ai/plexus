// The schema-driven plugin settings form (ux/settings.md section 1.2): draws
// the fields `schema-form-data.js` derives from a plugin's config schema, and
// reads them back as the plugin's settings. Every control has an unset state
// (empty text, "(default)"), which removes the key so the schema default
// applies. The rules live in `schema-form-data.js`.

import { dumpYaml, parseYaml } from "./board-columns.js";
import { h } from "./dom.js";
import { isMapping, parseEntry, valueAt } from "./schema-form-data.js";

/**
 * @typedef {import("./schema-form-data.js").Field} Field
 * @typedef {import("./schema-form-data.js").Kind} Kind
 *
 * @typedef {object} Control
 * @property {HTMLElement} el
 * @property {() => { ok: boolean, value?: unknown }} get The control's value
 *   (undefined when unset); not ok when its entry is invalid (the error is
 *   shown at the control).
 * @property {(path: string[], message: string) => boolean} setError Shows a
 *   server message at the control for that path; true when it took it.
 */

/** @param {unknown} v */
const text = (v) => (v === undefined || v === null ? "" : String(v));

/** @param {unknown} d */
function defaultText(d) {
  if (d === undefined) return "";
  return typeof d === "object" ? JSON.stringify(d) : String(d);
}

/**
 * The error line of a control.
 * @param {string} id
 */
function errorLine(id) {
  return h("p", { class: "px-field-error", id, role: "alert", hidden: true });
}

/** @param {HTMLElement} line @param {string | null} message */
function show(line, message) {
  line.textContent = message ?? "";
  line.hidden = message === null;
}

/**
 * A scalar (string, number, integer, boolean, enum) as one input or select.
 * @param {Record<string, any>} schema
 * @param {Kind} kind
 * @param {unknown} value
 * @param {unknown} dflt
 * @param {string} id
 * @param {string} label For the accessible name.
 * @returns {{ el: HTMLInputElement | HTMLSelectElement, read: () => { ok: boolean, value?: unknown, message?: string } }}
 */
function scalarInput(schema, kind, value, dflt, id, label) {
  if (kind === "boolean" || kind === "enum") {
    const choices =
      kind === "boolean"
        ? [true, false]
        : /** @type {unknown[]} */ (schema.enum);
    const select = /** @type {HTMLSelectElement} */ (
      h(
        "select",
        { id, "aria-label": label },
        h(
          "option",
          { value: "" },
          dflt === undefined ? "(not set)" : `(default: ${defaultText(dflt)})`,
        ),
        choices.map((c) => h("option", { value: String(c) }, String(c))),
      )
    );
    select.value = value === undefined ? "" : String(value);
    return {
      el: select,
      read: () => parseEntry(schema, kind, select.value),
    };
  }
  const input = /** @type {HTMLInputElement} */ (
    h("input", {
      id,
      type: "text",
      inputmode: kind === "string" ? null : "decimal",
      autocomplete: "off",
      "aria-label": label,
      placeholder: defaultText(dflt),
    })
  );
  input.value = text(value);
  return { el: input, read: () => parseEntry(schema, kind, input.value) };
}

/**
 * Draws one field.
 * @param {Field} field
 * @param {unknown} root The settings the form edits.
 * @param {string} base Id prefix.
 * @returns {Control}
 */
export function fieldControl(field, root, base) {
  const id = `${base}-${field.path.join("-")}`;
  const value = valueAt(root, field.path);
  const err = errorLine(`${id}-err`);
  const label = field.path.join(".");

  /** @param {Node[]} body */
  const wrap = (...body) =>
    h(
      "div",
      { class: "px-sf-field", "data-testid": `field-${label}` },
      h(
        "label",
        { for: id },
        h("code", {}, field.key),
        field.required ? h("span", { class: "px-required" }, " *") : null,
      ),
      ...body,
      field.help
        ? h("p", { class: "px-help", id: `${id}-help` }, field.help)
        : null,
      field.layer
        ? h(
            "p",
            { class: "px-warn-text px-help" },
            field.layer === "env"
              ? "Set in the environment; a change here does not apply."
              : "Set in config/local.yaml; a change here does not apply until it is removed there.",
          )
        : null,
      err,
    );

  if (field.kind === "object") {
    const kids = (field.children ?? []).map((c) => fieldControl(c, root, base));
    const set = h(
      "fieldset",
      { class: "px-fieldset", "data-testid": `field-${label}` },
      h("legend", {}, h("code", {}, field.key)),
      field.help ? h("p", { class: "px-help" }, field.help) : null,
      kids.map((k) => k.el),
      err,
    );
    return {
      el: set,
      get() {
        /** @type {Record<string, unknown>} */
        const out = {};
        let ok = true;
        for (const [i, child] of (field.children ?? []).entries()) {
          const r = kids[i].get();
          if (!r.ok) ok = false;
          else if (r.value !== undefined) out[child.key] = r.value;
        }
        return { ok, value: ok ? out : undefined };
      },
      setError(path, message) {
        if (path.length === field.path.length) {
          show(err, message);
          return true;
        }
        return kids.some((k) => k.setError(path, message));
      },
    };
  }

  if (field.kind === "yaml") {
    const sample = field.default === undefined ? field.example : field.default;
    const area = /** @type {HTMLTextAreaElement} */ (
      h("textarea", {
        id,
        rows: 4,
        class: "px-yaml",
        spellcheck: "false",
        "aria-label": `${label} (YAML)`,
        placeholder: sample === undefined ? "" : dumpYaml(sample).trimEnd(),
      })
    );
    area.value = value === undefined ? "" : dumpYaml(value).trimEnd();
    return {
      el: wrap(
        area,
        field.example === undefined
          ? null
          : h(
              "div",
              { class: "px-help", "data-testid": `example-${label}` },
              "Example:",
              h("pre", {}, dumpYaml(field.example).trimEnd()),
            ),
      ),
      get() {
        if (area.value.trim() === "") {
          show(err, null);
          return { ok: true, value: undefined };
        }
        try {
          const parsed = parseYaml(area.value);
          show(err, null);
          return { ok: true, value: parsed };
        } catch (e) {
          show(err, e instanceof Error ? e.message : String(e));
          return { ok: false };
        }
      },
      setError(path, message) {
        if (path.join(".") !== label) return false;
        show(err, message);
        return true;
      },
    };
  }

  if (field.kind === "list") {
    const itemKind = /** @type {Kind} */ (field.item);
    const itemSchema = {
      ...(field.schema.items ?? {}),
    };
    const rows = h("div", { class: "px-rows" });
    /** @type {{ row: HTMLElement, read: () => { ok: boolean, value?: unknown, message?: string }, line: HTMLElement }[]} */
    const items = [];
    const addRow = (/** @type {unknown} */ v) => {
      const n = items.length;
      const input = scalarInput(
        itemSchema,
        itemKind,
        v,
        undefined,
        `${id}-${n}`,
        `${label} item`,
      );
      const line = errorLine(`${id}-${n}-err`);
      const row = h(
        "div",
        { class: "px-row" },
        input.el,
        h(
          "button",
          {
            type: "button",
            "aria-label": `Remove ${label} item`,
            onclick: () => {
              items.splice(
                items.findIndex((i) => i.row === row),
                1,
              );
              row.remove();
            },
          },
          "Remove",
        ),
        line,
      );
      items.push({ row, read: input.read, line });
      rows.append(row);
    };
    const wasSet = Array.isArray(value);
    if (Array.isArray(value)) for (const v of value) addRow(v);
    const add = h(
      "button",
      { type: "button", onclick: () => addRow(undefined) },
      "Add",
    );
    return {
      el: wrap(rows, add),
      get() {
        /** @type {unknown[]} */
        const out = [];
        let ok = true;
        for (const item of items) {
          const r = item.read();
          if (!r.ok) {
            show(item.line, r.message ?? "Not valid.");
            ok = false;
          } else {
            show(item.line, null);
            if (r.value !== undefined) out.push(r.value);
          }
        }
        if (!ok) return { ok: false };
        return {
          ok: true,
          value: !wasSet && out.length === 0 ? undefined : out,
        };
      },
      setError(path, message) {
        if (path.slice(0, field.path.length).join(".") !== label) return false;
        const at = Number(path[field.path.length]);
        const line = Number.isInteger(at) ? items[at]?.line : undefined;
        show(line ?? err, message);
        return true;
      },
    };
  }

  if (field.kind === "map") {
    const valueKind = /** @type {Kind} */ (field.item);
    const valueSchema = { ...(field.schema.additionalProperties ?? {}) };
    const rows = h("div", { class: "px-rows" });
    /** @type {{ row: HTMLElement, key: HTMLInputElement, read: () => { ok: boolean, value?: unknown, message?: string }, line: HTMLElement }[]} */
    const items = [];
    const addRow = (/** @type {string} */ k, /** @type {unknown} */ v) => {
      const n = items.length;
      const key = /** @type {HTMLInputElement} */ (
        h("input", {
          type: "text",
          autocomplete: "off",
          "aria-label": `${label} key`,
          placeholder: "key",
        })
      );
      key.value = k;
      const input = scalarInput(
        valueSchema,
        valueKind,
        v,
        undefined,
        `${id}-${n}`,
        `${label} value`,
      );
      const line = errorLine(`${id}-${n}-err`);
      const row = h(
        "div",
        { class: "px-row" },
        key,
        input.el,
        h(
          "button",
          {
            type: "button",
            "aria-label": `Remove ${label} entry`,
            onclick: () => {
              items.splice(
                items.findIndex((i) => i.row === row),
                1,
              );
              row.remove();
            },
          },
          "Remove",
        ),
        line,
      );
      items.push({ row, key, read: input.read, line });
      rows.append(row);
    };
    if (isMapping(value)) {
      for (const [k, v] of Object.entries(value)) addRow(k, v);
    }
    const add = h(
      "button",
      { type: "button", onclick: () => addRow("", undefined) },
      "Add",
    );
    return {
      el: wrap(
        rows,
        add,
        field.default === undefined
          ? null
          : h(
              "p",
              { class: "px-help" },
              `Default: ${defaultText(field.default)}`,
            ),
      ),
      get() {
        /** @type {Record<string, unknown>} */
        const out = {};
        let ok = true;
        for (const item of items) {
          const k = item.key.value.trim();
          const r = item.read();
          if (!r.ok) {
            show(item.line, r.message ?? "Not valid.");
            ok = false;
          } else if (k === "" && r.value !== undefined) {
            show(item.line, "Give the entry a key.");
            ok = false;
          } else if (k !== "" && Object.hasOwn(out, k)) {
            show(item.line, `The key ${k} is used twice.`);
            ok = false;
          } else {
            show(item.line, null);
            if (k !== "" && r.value !== undefined) out[k] = r.value;
          }
        }
        return ok
          ? { ok: true, value: Object.keys(out).length === 0 ? undefined : out }
          : { ok: false };
      },
      setError(path, message) {
        if (path.slice(0, field.path.length).join(".") !== label) return false;
        const k = path[field.path.length];
        const line = items.find((i) => i.key.value.trim() === k)?.line;
        show(line ?? err, message);
        return true;
      },
    };
  }

  const input = scalarInput(
    field.schema,
    field.kind,
    value,
    field.default,
    id,
    label,
  );
  return {
    el: wrap(input.el),
    get() {
      const r = input.read();
      if (!r.ok) {
        show(err, r.message ?? "Not valid.");
        return { ok: false };
      }
      show(err, null);
      return { ok: true, value: r.value };
    },
    setError(path, message) {
      if (path.join(".") !== label) return false;
      show(err, message);
      return true;
    },
  };
}

/**
 * The form of one plugin's settings.
 * @param {{ fields: Field[], values: Record<string, unknown>, idBase: string }} o
 * @returns {{ el: HTMLElement, read: () => { ok: boolean, value: Record<string, unknown> }, showErrors: (errors: Map<string, string>) => void }}
 */
export function createFieldsForm({ fields, values, idBase }) {
  const controls = fields.map((f) => fieldControl(f, values, idBase));
  const top = errorLine(`${idBase}-err`);
  return {
    el: h(
      "div",
      { class: "px-schema-form" },
      controls.map((c) => c.el),
      top,
    ),
    read() {
      /** @type {Record<string, unknown>} */
      const out = {};
      let ok = true;
      for (const [i, field] of fields.entries()) {
        const r = controls[i].get();
        if (!r.ok) ok = false;
        else if (r.value !== undefined) out[field.key] = r.value;
      }
      return { ok, value: out };
    },
    showErrors(errors) {
      show(top, null);
      for (const [path, message] of errors) {
        const segments = path === "" ? [] : path.split(".");
        const took =
          segments.length > 0 &&
          controls.some((c) => c.setError(segments, message));
        if (!took) show(top, message);
      }
    },
  };
}
