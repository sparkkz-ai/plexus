// src/settings/settings.tsx
import { createRoot as createRoot2 } from "./react.js";

// src/board/parts.tsx
import { useLayoutEffect, useRef } from "./react.js";
import { PATHS } from "/assets/icons.js";
import { jsx } from "./react.js";
var Icon = ({ name, size = 22 }) => /* @__PURE__ */ jsx(
  "svg",
  {
    className: "px-icon",
    viewBox: "0 0 24 24",
    width: size,
    height: size,
    strokeWidth: name === "more" ? 4.5 : void 0,
    "aria-hidden": "true",
    children: /* @__PURE__ */ jsx("path", { d: PATHS[name] })
  }
);
function Slot(props) {
  const box = useRef(null);
  const { make, of, className } = props;
  useLayoutEffect(() => {
    const made = make();
    box.current?.replaceChildren(...Array.isArray(made) ? made : [made]);
  }, [of]);
  return /* @__PURE__ */ jsx("div", { ref: box, className: className ?? "px-slot" });
}

// src/settings/appearance.tsx
import { useEffect as useEffect2, useState as useState2 } from "./react.js";
import {
  MODES,
  reloadColours,
  setTheme,
  storedTheme,
  THEME_EVENT
} from "/assets/theme.js";

// src/loader.tsx
import { useSyncExternalStore } from "./react.js";
import {
  ApiError,
  NetworkError
} from "/assets/api.js";
import { Fragment, jsx as jsx2, jsxs } from "./react.js";
var LOADING_AFTER_MS = 150;
var Loader = class {
  phase = "wait";
  data = null;
  error = null;
  #read;
  #rev = -1;
  #drawn = "";
  #seq = 0;
  #version = 0;
  #listeners = /* @__PURE__ */ new Set();
  constructor(read2) {
    this.#read = read2;
  }
  subscribe = (listener) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  version = () => this.#version;
  changed() {
    this.#version++;
    for (const listener of this.#listeners) listener();
  }
  /** Reads again; what is on screen stays until the answer is here. */
  refetch = async () => {
    const mine = ++this.#seq;
    const timer = setTimeout(() => {
      if (mine !== this.#seq || this.phase !== "wait") return;
      this.phase = "loading";
      this.changed();
    }, LOADING_AFTER_MS);
    try {
      const { result, rev } = await this.#read();
      if (mine !== this.#seq || rev < this.#rev) return;
      this.#rev = rev;
      const now = JSON.stringify(result);
      if (this.phase === "ready" && now === this.#drawn) return;
      this.#drawn = now;
      this.data = result;
      this.error = null;
      this.phase = "ready";
      this.changed();
    } catch (err) {
      if (mine === this.#seq) this.#fail(err);
    } finally {
      clearTimeout(timer);
    }
  };
  retry = () => {
    this.phase = "wait";
    this.changed();
    void this.refetch();
  };
  #fail(err) {
    if (err instanceof NetworkError) return;
    if (err instanceof ApiError && err.status === 401) return;
    const code = err instanceof ApiError ? err.code : void 0;
    if (this.phase === "ready" && code !== "not_found") return;
    this.phase = "error";
    this.error = {
      message: err instanceof ApiError ? err.message : String(err),
      code
    };
    this.changed();
  }
};
function useLoader(loader) {
  useSyncExternalStore(loader.subscribe, loader.version);
  return loader;
}
function Loaded(props) {
  const { phase, data, error, retry } = useLoader(props.loader);
  if (phase === "wait") return null;
  return /* @__PURE__ */ jsxs("div", { "data-state": phase, children: [
    phase === "loading" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx2("span", { className: "px-sr", children: "Loading" }),
      /* @__PURE__ */ jsx2("div", { className: "px-skeleton", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx2("div", { className: "px-skeleton", "aria-hidden": "true" }),
      /* @__PURE__ */ jsx2("div", { className: "px-skeleton", "aria-hidden": "true" })
    ] }),
    phase === "error" && error?.code === "not_found" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx2("p", { children: "Not found" }),
      /* @__PURE__ */ jsx2("a", { href: "#/board", children: "Back to the Board" })
    ] }),
    phase === "error" && error?.code !== "not_found" && /* @__PURE__ */ jsxs(Fragment, { children: [
      /* @__PURE__ */ jsx2("p", { className: "px-error-message", children: error?.message }),
      error?.code && /* @__PURE__ */ jsx2("p", { className: "px-error-code", children: /* @__PURE__ */ jsx2("code", { children: error.code }) }),
      /* @__PURE__ */ jsx2("button", { type: "button", onClick: retry, children: "Try again" })
    ] }),
    phase === "ready" && data !== null && props.children(data)
  ] });
}

// src/settings/parts.tsx
import { useEffect, useState } from "./react.js";
import { confirmDialog } from "/assets/dialog.js";
import { showToast } from "/assets/toasts.js";
import { jsx as jsx3, jsxs as jsxs2 } from "./react.js";
function useTabLoader({ watch }, read2, events) {
  const [loader] = useState(() => new Loader(read2));
  useWatch(watch, loader.refetch, events);
  return loader;
}
function useWatch(watch, fn, events) {
  useEffect(() => {
    fn();
    return watch(fn, events);
  }, []);
}
function Panel(props) {
  const { title, name, note, tools, children } = props;
  return /* @__PURE__ */ jsxs2(
    "section",
    {
      className: "pt-panel",
      "aria-label": name ?? (typeof title === "string" ? title : void 0),
      children: [
        (title || tools) && /* @__PURE__ */ jsxs2("header", { className: "pt-panel-head", children: [
          /* @__PURE__ */ jsxs2("div", { children: [
            title && /* @__PURE__ */ jsx3("h2", { children: title }),
            note && /* @__PURE__ */ jsx3("p", { className: "px-muted", children: note })
          ] }),
          tools && /* @__PURE__ */ jsx3("div", { className: "pt-tools", children: tools })
        ] }),
        children
      ]
    }
  );
}
var Setting = (props) => /* @__PURE__ */ jsxs2("div", { className: "pt-setting", children: [
  /* @__PURE__ */ jsxs2("div", { children: [
    /* @__PURE__ */ jsx3("label", { htmlFor: props.id, children: props.label }),
    props.help && /* @__PURE__ */ jsx3("p", { className: "px-muted", children: props.help })
  ] }),
  /* @__PURE__ */ jsx3("div", { className: "pt-tools", children: props.children })
] });
var State = (props) => /* @__PURE__ */ jsx3("span", { className: "pt-state", "data-tone": props.tone, "data-testid": props.testId, children: props.children });
function Write(props) {
  return /* @__PURE__ */ jsx3(
    "button",
    {
      type: "button",
      className: props.primary ? "px-primary" : void 0,
      "data-px-write": "",
      "aria-label": props.label,
      disabled: props.disabled,
      onClick: () => void props.onClick(),
      children: props.children
    }
  );
}
function Copy({ text, label }) {
  const copy = () => void navigator.clipboard?.writeText(text).then(() => showToast("Copied.")).catch(() => {
  });
  return /* @__PURE__ */ jsx3("button", { type: "button", "aria-label": label, onClick: copy, children: "Copy" });
}
var plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
function SecretRow(props) {
  const { secret, ctx, required, usedBy, onChanged } = props;
  const { name, present, backend } = secret;
  const [entering, setEntering] = useState(false);
  const remove = async () => {
    const sure = await confirmDialog({
      title: `Remove ${name}?`,
      content: [`Plugins that use it: ${usedBy.join(", ") || "none"}.`],
      label: "Remove"
    });
    if (sure && await ctx.run("secret.delete", { name }) !== void 0) {
      await onChanged();
    }
  };
  return /* @__PURE__ */ jsxs2("li", { className: "pt-item", "data-testid": `secret-${name}`, children: [
    /* @__PURE__ */ jsxs2("div", { className: "pt-line", children: [
      /* @__PURE__ */ jsxs2("div", { className: "pt-what", children: [
        props.label && /* @__PURE__ */ jsx3("b", { children: props.label }),
        /* @__PURE__ */ jsx3("code", { children: name }),
        props.showUse && /* @__PURE__ */ jsx3("span", { className: "px-muted", children: usedBy.join(", ") })
      ] }),
      /* @__PURE__ */ jsx3(
        State,
        {
          tone: present ? "ok" : required ? "warn" : "off",
          testId: `secret-state-${name}`,
          children: present ? `set${backend === "env" ? " (environment)" : ""}` : required ? "missing" : "not set"
        }
      ),
      /* @__PURE__ */ jsxs2("div", { className: "pt-tools", children: [
        !entering && /* @__PURE__ */ jsx3(
          Write,
          {
            label: `${present ? "Replace" : "Set"} ${name}`,
            onClick: () => setEntering(true),
            children: present ? "Replace" : "Set"
          }
        ),
        present && /* @__PURE__ */ jsx3(Write, { label: `Remove ${name}`, onClick: remove, children: "Remove" })
      ] })
    ] }),
    entering && /* @__PURE__ */ jsx3(
      SecretEntry,
      {
        name,
        ctx,
        onDone: async (saved) => {
          if (saved) await onChanged();
          setEntering(false);
        }
      }
    )
  ] });
}
function SecretEntry(props) {
  const { name, ctx, onDone } = props;
  const save = async (form) => {
    const field = form.elements.namedItem("value");
    if (field.value === "") return;
    const args = { name, value: field.value };
    let done;
    try {
      done = await ctx.run("secret.set", args, { thing: `Secret ${name}` });
    } finally {
      field.value = "";
      args.value = "";
    }
    if (done === void 0) return;
    showToast(`Secret ${name} saved. The plugin restarts.`);
    onDone(true);
  };
  return /* @__PURE__ */ jsxs2(
    "form",
    {
      className: "pt-entry",
      onSubmit: (e) => {
        e.preventDefault();
        void save(e.currentTarget);
      },
      children: [
        /* @__PURE__ */ jsx3(
          "input",
          {
            ref: (el) => el?.focus(),
            name: "value",
            type: "password",
            autoComplete: "off",
            "aria-label": `Value for ${name}`
          }
        ),
        /* @__PURE__ */ jsx3(
          "button",
          {
            type: "submit",
            className: "px-primary",
            "data-px-write": "",
            "aria-label": `Save ${name}`,
            children: "Save"
          }
        ),
        /* @__PURE__ */ jsx3("button", { type: "button", onClick: () => onDone(false), children: "Cancel" })
      ]
    }
  );
}

// src/settings/appearance.tsx
import { Fragment as Fragment2, jsx as jsx4, jsxs as jsxs3 } from "./react.js";
function Choices(props) {
  const [picked, setPicked] = useState2(null);
  const choose = async (value) => {
    setPicked(value);
    await props.pick(value);
    setPicked(null);
  };
  return /* @__PURE__ */ jsxs3("fieldset", { className: "pt-choices", children: [
    /* @__PURE__ */ jsx4("legend", { children: props.title }),
    props.choices.map(({ value, label, swatch }) => /* @__PURE__ */ jsxs3("label", { children: [
      /* @__PURE__ */ jsx4(
        "input",
        {
          type: "radio",
          name: props.name,
          value,
          checked: value === (picked ?? props.value),
          onChange: () => void choose(value)
        }
      ),
      swatch && /* @__PURE__ */ jsx4(
        "span",
        {
          className: "px-swatch",
          "data-swatch": value,
          "aria-hidden": "true"
        }
      ),
      label
    ] }, value))
  ] });
}
function Appearance(props) {
  const { ctx } = props;
  const [mode, setMode] = useState2(storedTheme);
  useEffect2(() => {
    const read2 = () => setMode(storedTheme());
    window.addEventListener(THEME_EVENT, read2);
    return () => window.removeEventListener(THEME_EVENT, read2);
  }, []);
  const loader = useTabLoader(
    props,
    () => ctx.api.read("theme.list"),
    /^config\.changed$/
  );
  const choose = async (kind, id) => {
    await ctx.run("config.set", { key: `themes.${kind}`, value: id });
    reloadColours();
    await loader.refetch();
  };
  const of = (themes, dark) => themes.filter((t) => t.dark === dark).map((t) => ({ value: t.id, label: t.name, swatch: true }));
  return /* @__PURE__ */ jsxs3(Fragment2, { children: [
    /* @__PURE__ */ jsxs3(Panel, { children: [
      /* @__PURE__ */ jsx4(
        Choices,
        {
          title: "Show",
          name: "px-mode",
          choices: [...MODES].map(([value, label]) => ({ value, label })),
          value: mode,
          pick: setTheme
        }
      ),
      /* @__PURE__ */ jsx4("p", { className: "px-muted", children: "Saved in this browser only. The switch at the top of the page is the same setting." })
    ] }),
    /* @__PURE__ */ jsx4(Loaded, { loader, children: ({ themes, light, dark, problems }) => /* @__PURE__ */ jsxs3(Panel, { children: [
      /* @__PURE__ */ jsx4(
        Choices,
        {
          title: "Light theme",
          name: "px-light",
          choices: of(themes, false),
          value: light,
          pick: (id) => choose("light", id)
        }
      ),
      /* @__PURE__ */ jsx4(
        Choices,
        {
          title: "Dark theme",
          name: "px-dark",
          choices: of(themes, true),
          value: dark,
          pick: (id) => choose("dark", id)
        }
      ),
      problems.length > 0 && /* @__PURE__ */ jsxs3("div", { className: "pt-warning", role: "status", children: [
        /* @__PURE__ */ jsx4("h3", { children: "To check in custom/themes.yaml" }),
        /* @__PURE__ */ jsx4("ul", { children: problems.map((p) => /* @__PURE__ */ jsx4("li", { children: p }, p)) })
      ] }),
      /* @__PURE__ */ jsx4("p", { children: /* @__PURE__ */ jsx4(
        "a",
        {
          className: "px-button",
          href: "#/settings/files?path=custom/themes.yaml",
          children: "Edit your own themes"
        }
      ) })
    ] }) })
  ] });
}

// src/settings/board.tsx
import { useState as useState3 } from "./react.js";
import {
  columnErrors,
  dumpYaml,
  parseYaml
} from "/assets/board-columns.js";
import { showToast as showToast2 } from "/assets/toasts.js";
import { jsx as jsx5, jsxs as jsxs4 } from "./react.js";
var STATUS_TITLES = ["To do", "Active", "Waiting", "Parked", "Done"];
function read(text) {
  try {
    const columns = parseYaml(text) ?? [];
    const errors = columnErrors(columns);
    return errors.length > 0 ? { errors } : { columns };
  } catch (err) {
    return { errors: [err.message] };
  }
}
var Shown = (props) => /* @__PURE__ */ jsxs4("li", { "data-own": props.own ? "" : void 0, children: [
  /* @__PURE__ */ jsx5("b", { children: props.title }),
  props.note && /* @__PURE__ */ jsx5("span", { className: "px-muted", children: props.note })
] });
function Editor({ saved, ctx }) {
  const [typed, setTyped] = useState3(null);
  const [valid, setValid] = useState3(null);
  const text = typed ?? dumpYaml(saved);
  const now = read(text);
  const errors = "errors" in now ? now.errors : [];
  const columns = "columns" in now ? now.columns : valid ?? saved;
  const save = async () => {
    const done = await ctx.run(
      "config.set",
      { key: "board.columns", value: columns },
      { thing: "Work columns" }
    );
    if (done) showToast2("Work columns saved.");
  };
  return /* @__PURE__ */ jsxs4("div", { className: "pt-columns", children: [
    /* @__PURE__ */ jsxs4("div", { children: [
      /* @__PURE__ */ jsx5("label", { htmlFor: "px-board-columns", children: "Work columns (YAML)" }),
      /* @__PURE__ */ jsx5(
        "textarea",
        {
          id: "px-board-columns",
          className: "pt-code",
          rows: 18,
          spellCheck: false,
          value: text,
          onChange: (e) => {
            setTyped(e.target.value);
            const next = read(e.target.value);
            if ("columns" in next) setValid(next.columns);
          }
        }
      ),
      /* @__PURE__ */ jsx5("div", { role: "alert", className: "px-warn-text", children: /* @__PURE__ */ jsx5("ul", { children: errors.map((e) => /* @__PURE__ */ jsx5("li", { children: e }, e)) }) }),
      /* @__PURE__ */ jsx5(
        Write,
        {
          primary: true,
          disabled: typed === null || errors.length > 0,
          onClick: save,
          children: "Save"
        }
      )
    ] }),
    /* @__PURE__ */ jsxs4("section", { "aria-label": "Board preview", children: [
      /* @__PURE__ */ jsx5("h3", { children: "Preview" }),
      /* @__PURE__ */ jsxs4("ul", { className: "pt-preview", children: [
        /* @__PURE__ */ jsx5(Shown, { title: "Inbox" }),
        columns.map((c) => /* @__PURE__ */ jsx5(
          Shown,
          {
            own: true,
            title: c.title,
            note: Object.entries(c.match).map(([k, v]) => `${k}: ${[v].flat().join(", ")}`).join("; ")
          },
          c.id
        )),
        STATUS_TITLES.map((t) => /* @__PURE__ */ jsx5(Shown, { title: t }, t))
      ] })
    ] })
  ] });
}
function Board(props) {
  const { ctx } = props;
  const loader = useTabLoader(
    props,
    async () => {
      const key = "board.columns";
      const reply = await ctx.api.read("config.show", { key });
      return { rev: reply.rev, result: reply.result.values[key]?.value ?? [] };
    },
    /^config\.changed$/
  );
  return /* @__PURE__ */ jsx5(
    Panel,
    {
      title: "Work columns",
      note: "Columns of your own, ahead of the ones for each status. A job goes in the first column it matches.",
      children: /* @__PURE__ */ jsx5(Loaded, { loader, children: (saved) => /* @__PURE__ */ jsx5(Editor, { saved, ctx }) })
    }
  );
}

// src/settings/credentials.tsx
import {
  ApiError as ApiError2,
  stayOnSignOut
} from "/assets/api.js";
import { confirmDialog as confirmDialog2 } from "/assets/dialog.js";
import { errorText } from "/assets/errors.js";
import { showSignedOut } from "/assets/signed-out.js";
import { showToast as showToast3 } from "/assets/toasts.js";
import { Fragment as Fragment3, jsx as jsx6, jsxs as jsxs5 } from "./react.js";
async function signOutBy({ ctx }, name, args) {
  stayOnSignOut(true);
  try {
    await ctx.api.write(name, args);
  } catch (err) {
    stayOnSignOut(false);
    if (err instanceof ApiError2 && err.status !== 401) {
      showToast3(errorText(err), { error: true });
    }
    return;
  }
  showSignedOut();
}
function Tokens(props) {
  const confirmed = async (title, text, label, run) => {
    if (await confirmDialog2({ title, content: [text], label })) await run();
  };
  return /* @__PURE__ */ jsxs5(Panel, { title: "Tokens and sign-in", children: [
    /* @__PURE__ */ jsx6(
      Setting,
      {
        id: "pt-rotate-agent",
        label: "Agent token",
        help: "What sessions you started by hand use to reach Plexus.",
        children: /* @__PURE__ */ jsx6(
          Write,
          {
            onClick: () => confirmed(
              "Rotate agent token",
              "Sessions you started by hand need a new token (plexus session register). Sessions that Plexus started keep theirs.",
              "Rotate",
              async () => {
                const args = { credential: "agent" };
                if (await props.ctx.run("auth.rotate", args)) {
                  showToast3("Agent token rotated.");
                }
              }
            ),
            children: "Rotate agent token"
          }
        )
      }
    ),
    /* @__PURE__ */ jsx6(
      Setting,
      {
        id: "pt-rotate-user",
        label: "User token",
        help: "What this dashboard and the tray app use.",
        children: /* @__PURE__ */ jsx6(
          Write,
          {
            onClick: () => confirmed(
              "Rotate user token",
              "This signs out every browser, including this one. The tray app reads the new token from the secret store.",
              "Rotate",
              () => signOutBy(props, "auth.rotate", { credential: "user" })
            ),
            children: "Rotate user token"
          }
        )
      }
    ),
    /* @__PURE__ */ jsxs5(Setting, { id: "pt-sign-out", label: "Browsers", children: [
      /* @__PURE__ */ jsx6(Write, { onClick: () => signOutBy(props, "auth.signOut", {}), children: "Sign out this browser" }),
      /* @__PURE__ */ jsx6(
        Write,
        {
          onClick: () => confirmed(
            "Sign out all browsers",
            "Sign out every browser?",
            "Sign out",
            () => signOutBy(props, "auth.signOut", { all: true })
          ),
          children: "Sign out all browsers"
        }
      )
    ] })
  ] });
}
function Credentials(props) {
  const { ctx } = props;
  const loader = useTabLoader(
    props,
    async () => {
      const [secrets, plugins] = await Promise.all([
        ctx.api.read("secret.list"),
        ctx.api.read("plugin.list").then((r) => r.result.plugins).catch(() => [])
      ]);
      return {
        rev: secrets.rev,
        result: { secrets: secrets.result.secrets, plugins }
      };
    },
    /^plugin\.state$/
  );
  return /* @__PURE__ */ jsxs5(Fragment3, { children: [
    /* @__PURE__ */ jsx6(Loaded, { loader, children: ({ secrets, plugins }) => {
      const off = new Set(
        plugins.filter((p) => p.state === "disabled").map((p) => p.id)
      );
      const required = (s) => {
        const by = plugins.filter((p) => s.declared_by.includes(p.id));
        return by.length === 0 || by.some(
          (p) => p.secrets?.some((d) => d.name === s.name && d.required)
        );
      };
      const shown = secrets.filter(
        (s) => s.present || !s.declared_by.every((id) => off.has(id))
      );
      return /* @__PURE__ */ jsx6(
        Panel,
        {
          title: "Secrets",
          note: "Kept in this computer's own secret store. A value is never shown again once it is saved.",
          children: shown.length === 0 ? /* @__PURE__ */ jsx6("p", { className: "px-muted", children: "No plugin that is on needs a secret." }) : /* @__PURE__ */ jsx6("ul", { className: "pt-list", children: shown.map((s) => /* @__PURE__ */ jsx6(
            SecretRow,
            {
              secret: s,
              ctx,
              required: required(s),
              usedBy: s.declared_by,
              showUse: true,
              onChanged: loader.refetch
            },
            s.name
          )) })
        }
      );
    } }),
    /* @__PURE__ */ jsx6(Tokens, { ...props })
  ] });
}

// src/settings/files.tsx
import { useEffect as useEffect4, useRef as useRef3, useState as useState5 } from "./react.js";
import { confirmDialog as confirmDialog3 } from "/assets/dialog.js";
import { h } from "/assets/dom.js";
import { showToast as showToast4 } from "/assets/toasts.js";

// src/parts.tsx
import { useEffect as useEffect3, useId, useRef as useRef2, useState as useState4 } from "./react.js";
import { ApiError as ApiError3 } from "/assets/api.js";
import { renderMarkdown } from "/assets/chat/markdown.js";
import { errorText as errorText2 } from "/assets/errors.js";
import { Fragment as Fragment4, jsx as jsx7, jsxs as jsxs6 } from "./react.js";
function failure(err) {
  if (!(err instanceof ApiError3)) return String(err);
  const errors = err.details?.errors;
  return errors?.length ? errors.map((e) => e.message).join(" ") : errorText2(err, { retryAfter: err.retryAfter });
}

// src/settings/files.tsx
import { jsx as jsx8, jsxs as jsxs7 } from "./react.js";
var NEW_FILE = "+new";
var STARTS = {
  "custom/themes.yaml": `# Your own dashboard themes. Choose them in Settings > Appearance.
# A theme takes the colours it does not name from its parent: light, dark,
# blueprint, aubergine or fern. Keep the quotes around a colour.
#
# Colours: background, surface, panel, card, text, muted, line, control,
# accent, accent-text, ok, warning, danger, info, focus, attention,
# attention-text, error, error-text

ocean:
  name: Ocean
  parent: dark
  colours:
    background: "#06202b"
    accent: "#4fd1c5"
`
};
var effectList = (effects) => effects.length === 0 ? "Only comments or layout change." : h(
  "ul",
  { class: "px-effects" },
  effects.map(
    (e) => h(
      "li",
      { class: e.loosens ? "px-warn-text" : null },
      e.loosens && h("strong", {}, "Less safe: "),
      e.text
    )
  )
);
function Files(props) {
  const { ctx, query, watch } = props;
  const [files, setFiles] = useState5([]);
  const [open, setOpen] = useState5(null);
  const [text, setText] = useState5("");
  const [status, setStatus] = useState5("");
  const newPath = useRef3(null);
  const wanted = useRef3("");
  const isNew = open?.sha256 === null;
  const dirty = open !== null && text !== open.text;
  const fail = (err) => setStatus(failure(err));
  const show = (file, typed = file.text) => {
    setOpen(file);
    setText(typed);
  };
  const load = async (path) => {
    wanted.current = path;
    const reply = await ctx.api.read("config.files", { path });
    if (wanted.current === path) show(reply.result.files[0]);
  };
  const list = async () => {
    const { result } = await ctx.api.read("config.files", {});
    setFiles(result.files);
    return result.files;
  };
  const openPath = async (path) => {
    wanted.current = path;
    const there = (await list()).some((f) => f.path === path);
    if (wanted.current !== path) return;
    if (there) return load(path);
    wanted.current = NEW_FILE;
    show({ path, sha256: null, text: "" }, STARTS[path] ?? "");
  };
  useEffect4(() => {
    if (isNew && newPath.current) {
      newPath.current.value = open.path;
      if (!open.path) newPath.current.focus();
    }
  }, [isNew, open]);
  const started = useRef3(false);
  useWatch(watch, () => {
    const first = !started.current;
    started.current = true;
    const path = query.path ?? "plexus.yaml";
    void (first ? openPath(path) : list()).catch(fail);
  });
  const choose = (path) => {
    if (dirty && !confirm("Discard the changes you have not saved?")) return;
    setStatus("");
    if (path === NEW_FILE) {
      wanted.current = NEW_FILE;
      show({ path: "", sha256: null, text: "" });
    } else void load(path).catch(fail);
  };
  const review = async (next) => {
    if (!open) return;
    const path = isNew ? newPath.current?.value.trim() ?? "" : open.path;
    const args = { path, text: next, base_sha256: open.sha256 };
    const word = next === null ? "Delete" : "Save";
    setStatus("");
    try {
      const check = await ctx.api.write("config.saveFile", {
        ...args,
        dry_run: true
      });
      const sure = await confirmDialog3({
        title: `${word} ${path}?`,
        content: [effectList(check.result.effects)],
        label: word
      });
      if (!sure) return;
      const { result } = await ctx.api.write("config.saveFile", args);
      showToast4(next === null ? "Deleted." : "Saved.");
      await openPath(next === null ? "plexus.yaml" : path);
      setStatus(
        result.restart.length ? `Restart Plexus to use the new ${result.restart.join(", ")}.` : "In effect now."
      );
    } catch (err) {
      fail(err);
    }
  };
  const keep = async () => {
    if (!open) return;
    try {
      await ctx.api.write("config.saveFile", {
        path: open.path,
        text: open.text,
        base_sha256: open.sha256
      });
      setOpen({ ...open, built_in_changed: false });
      await list();
    } catch (err) {
      fail(err);
    }
  };
  return /* @__PURE__ */ jsxs7(
    Panel,
    {
      title: "Everything Plexus reads from your config folder",
      note: "Each save is checked first and kept in the folder's history. Settings for this computer only (config/local.yaml) and secrets are not shown.",
      children: [
        /* @__PURE__ */ jsxs7("div", { className: "pt-file", children: [
          /* @__PURE__ */ jsxs7(
            "select",
            {
              "aria-label": "File",
              value: isNew ? NEW_FILE : open?.path ?? "",
              onChange: (e) => choose(e.target.value),
              children: [
                files.map((f) => /* @__PURE__ */ jsxs7("option", { value: f.path, children: [
                  f.path,
                  f.built_in_changed ? " (built-in changed)" : ""
                ] }, f.path)),
                /* @__PURE__ */ jsx8("option", { value: NEW_FILE, children: "New file\u2026" })
              ]
            }
          ),
          isNew && /* @__PURE__ */ jsx8(
            "input",
            {
              ref: newPath,
              type: "text",
              "aria-label": "Path of the new file",
              placeholder: "custom/fragments/my-notes.md"
            }
          )
        ] }),
        open?.built_in_changed && /* @__PURE__ */ jsxs7("div", { className: "pt-warning", children: [
          /* @__PURE__ */ jsx8("p", { children: "The built-in version changed since you wrote this." }),
          /* @__PURE__ */ jsx8(Write, { onClick: keep, children: "Keep mine" }),
          /* @__PURE__ */ jsxs7("details", { children: [
            /* @__PURE__ */ jsx8("summary", { children: "Show the built-in version" }),
            /* @__PURE__ */ jsx8("pre", { className: "px-config-built-in", children: open.built_in_text })
          ] })
        ] }),
        /* @__PURE__ */ jsx8(
          "textarea",
          {
            "aria-label": "Text",
            className: "px-config-text pt-code",
            spellCheck: false,
            rows: 24,
            value: text,
            onChange: (e) => setText(e.target.value)
          }
        ),
        /* @__PURE__ */ jsxs7("div", { className: "pt-tools", children: [
          /* @__PURE__ */ jsx8(Write, { primary: true, disabled: !dirty, onClick: () => review(text), children: "Review and save\u2026" }),
          open && !isNew && open.path !== "plexus.yaml" && /* @__PURE__ */ jsx8(Write, { onClick: () => review(null), children: "Delete\u2026" }),
          /* @__PURE__ */ jsx8("p", { role: "status", className: "px-config-status", children: status })
        ] })
      ]
    }
  );
}

// src/settings/host.tsx
import { useState as useState6 } from "./react.js";
import { Fragment as Fragment5, jsx as jsx9, jsxs as jsxs8 } from "./react.js";
function inherited(o, { every, own }) {
  const text = (value) => o.choices.find((c) => c.id === value)?.label;
  if (!own) {
    return `Default (${text(o.default)})`;
  }
  const shared = every.start_options.find((e) => e.id === o.id);
  return `As every project (${text(shared?.value ?? o.value)})`;
}
function Host(props) {
  const { ctx } = props;
  const [picked] = useState6({ project: "" });
  const loader = useTabLoader(props, async () => {
    const { project } = picked;
    const [every, own, projects] = await Promise.all([
      ctx.api.read("host.status"),
      project ? ctx.api.read("host.status", { job: project }) : null,
      ctx.api.read("job.list", { type: "project", limit: 200 }).then((r) => r.result.items).catch(() => [])
    ]);
    return {
      rev: every.rev,
      result: { every: every.result, own: own?.result ?? null, projects }
    };
  });
  const save = async (id, value) => {
    await ctx.run(
      "host.setOptions",
      {
        options: { [id]: value || null },
        ...picked.project ? { project: picked.project } : {}
      },
      { thing: "the start options" }
    );
    await loader.refetch();
  };
  return /* @__PURE__ */ jsx9(Loaded, { loader, children: (data) => {
    const { every, own, projects } = data;
    const options = (own ?? every).start_options;
    return /* @__PURE__ */ jsxs8(Fragment5, { children: [
      /* @__PURE__ */ jsx9(
        Panel,
        {
          title: every.name ?? "No host",
          note: "The app your agent sessions run in.",
          tools: /* @__PURE__ */ jsx9(State, { tone: every.state === "ready" ? "ok" : "warn", children: every.state })
        }
      ),
      /* @__PURE__ */ jsxs8(
        Panel,
        {
          title: "How sessions you start open",
          note: "These apply to sessions you start from the dashboard or the command line, not to workers an orchestrator starts.",
          children: [
            options.length === 0 ? /* @__PURE__ */ jsxs8("p", { className: "px-muted", children: [
              every.name ?? "This host",
              " offers no choices."
            ] }) : /* @__PURE__ */ jsx9(Setting, { id: "pt-host-for", label: "For", children: /* @__PURE__ */ jsxs8(
              "select",
              {
                id: "pt-host-for",
                value: picked.project,
                onChange: (e) => {
                  picked.project = e.target.value;
                  loader.changed();
                  void loader.refetch();
                },
                children: [
                  /* @__PURE__ */ jsx9("option", { value: "", children: "Every project" }),
                  projects.map((p) => /* @__PURE__ */ jsx9("option", { value: p.id, children: p.title }, p.id))
                ]
              }
            ) }),
            options.map((o) => {
              const set = own ? o.from === "project" : o.from !== "host";
              return /* @__PURE__ */ jsx9(
                Setting,
                {
                  id: `pt-host-${o.id}`,
                  label: o.label,
                  help: o.help,
                  children: /* @__PURE__ */ jsxs8(
                    "select",
                    {
                      id: `pt-host-${o.id}`,
                      "data-px-write": "",
                      value: set ? o.value : "",
                      onChange: (e) => void save(o.id, e.target.value),
                      children: [
                        /* @__PURE__ */ jsx9("option", { value: "", children: inherited(o, data) }),
                        o.choices.map((c) => /* @__PURE__ */ jsx9("option", { value: c.id, children: c.label }, c.id))
                      ]
                    }
                  )
                },
                o.id
              );
            })
          ]
        }
      )
    ] });
  } });
}

// src/settings/plugins.tsx
import { useState as useState8 } from "./react.js";
import { refSystem } from "/assets/card/refs.js";
import { loadErrorList } from "/assets/contributions.js";
import { confirmDialog as confirmDialog5 } from "/assets/dialog.js";
import {
  logPath,
  pluginNote
} from "/assets/package-plan.js";
import { addPackage } from "/assets/packages.js";

// src/settings/plugin-settings.tsx
import { useEffect as useEffect5, useLayoutEffect as useLayoutEffect2, useRef as useRef4, useState as useState7 } from "./react.js";
import {
  ApiError as ApiError4,
  NetworkError as NetworkError2
} from "/assets/api.js";
import { confirmDialog as confirmDialog4 } from "/assets/dialog.js";
import { createFieldsForm } from "/assets/schema-form.js";
import {
  buildFields,
  fieldErrors,
  saveCalls,
  secretRows,
  settingsOf
} from "/assets/schema-form-data.js";
import { showToast as showToast5 } from "/assets/toasts.js";
import { Fragment as Fragment6, jsx as jsx10, jsxs as jsxs9 } from "./react.js";
var POLL_MS = 1500;
var hasForm = (plugin) => Object.keys(plugin.config_schema?.properties ?? {}).length > 0;
var hasSettings = (plugin) => hasForm(plugin) || Boolean(plugin.secrets?.length) || Boolean(plugin.oauth);
function PluginSettings(props) {
  const { plugin, ctx, refetch, open } = props;
  const loader = useTabLoader(
    props,
    async () => {
      const key = `plugins.${plugin.id}`;
      try {
        const reply = await ctx.api.read("config.show", { key });
        return { rev: reply.rev, result: reply.result.values };
      } catch (err) {
        if (err instanceof ApiError4 && err.code === "not_found") {
          return { rev: Number.MAX_SAFE_INTEGER, result: {} };
        }
        throw err;
      }
    },
    /^(schedule\.run|plugin\.state|config\.changed)$/
  );
  useEffect5(() => {
    if (open) void loader.refetch();
  }, [open, plugin.state]);
  const [oauthSeen, setOauthSeen] = useState7(0);
  return /* @__PURE__ */ jsx10("div", { className: "pt-plugin", "data-testid": `plugin-settings-${plugin.id}`, children: /* @__PURE__ */ jsx10(Loaded, { loader, children: (shown) => /* @__PURE__ */ jsxs9(Fragment6, { children: [
    hasForm(plugin) && /* @__PURE__ */ jsx10(
      Form,
      {
        ...props,
        shown,
        saved: () => setOauthSeen(oauthSeen + 1)
      }
    ),
    plugin.oauth && /* @__PURE__ */ jsx10(
      SignIn,
      {
        ...props,
        seen: oauthSeen,
        changed: () => {
          void refetch();
          void loader.refetch();
        }
      }
    ),
    Boolean(plugin.secrets?.length) && /* @__PURE__ */ jsx10(Secrets, { ...props })
  ] }) }) });
}
function Form(props) {
  const { plugin, ctx, shown, saved, restart } = props;
  const box = useRef4(null);
  const form = useRef4(null);
  const before = useRef4({});
  const [status, setStatus] = useState7("");
  const [saving, setSaving] = useState7(false);
  useLayoutEffect2(() => {
    const { values, layers } = settingsOf(shown, plugin.id);
    if (form.current) {
      const read2 = form.current.read();
      if (!read2.ok || saveCalls(plugin.id, before.current, read2.value).length > 0) {
        return;
      }
    }
    before.current = values;
    form.current = createFieldsForm({
      fields: buildFields(plugin.config_schema ?? {}, values, layers),
      values,
      idBase: `px-pf-${plugin.id}`
    });
    box.current?.replaceChildren(form.current.el);
  }, [shown, plugin.id, plugin.config_schema]);
  const save = async () => {
    if (!form.current) return;
    setStatus("");
    const read2 = form.current.read();
    form.current.showErrors(/* @__PURE__ */ new Map());
    if (!read2.ok) return setStatus("Fix the marked fields first.");
    const calls = saveCalls(plugin.id, before.current, read2.value);
    if (calls.length === 0) return setStatus("Nothing changed.");
    setSaving(true);
    try {
      for (const call of calls) {
        await ctx.api.write("config.set", call);
        const key = call.key.split(".").slice(2).join(".");
        before.current = { ...before.current, [key]: call.value ?? void 0 };
      }
    } catch (err) {
      if (err instanceof NetworkError2) return;
      if (err instanceof ApiError4 && err.status !== 401) {
        form.current.showErrors(fieldErrors(plugin.id, err));
        setStatus("Not saved.");
      }
      return;
    } finally {
      setSaving(false);
    }
    before.current = structuredClone(read2.value);
    saved();
    setStatus("saved");
  };
  return /* @__PURE__ */ jsxs9("section", { "aria-label": `Settings of ${plugin.id}`, children: [
    /* @__PURE__ */ jsx10("div", { ref: box }),
    /* @__PURE__ */ jsxs9("div", { className: "pt-tools", children: [
      /* @__PURE__ */ jsx10(Write, { primary: true, disabled: saving, onClick: save, children: "Save" }),
      /* @__PURE__ */ jsx10("span", { className: "px-muted", role: "status", children: status === "saved" ? "Saved. Restart the plugin to use the new settings." : status }),
      status === "saved" && /* @__PURE__ */ jsxs9(
        Write,
        {
          onClick: async () => {
            await restart();
            setStatus("");
          },
          children: [
            "Restart ",
            plugin.id
          ]
        }
      )
    ] })
  ] });
}
function statusLine(s, clientId) {
  const why = s.error ? ` Last problem: ${s.error.replaceAll("_", " ")}.` : "";
  if (s.state === "pending") return "Waiting for you to finish in the browser\u2026";
  if (s.state === "signed_in") {
    const as = s.user_id ? ` as ${s.user_id}` : "";
    return `Signed in${as}. The token refreshes automatically.${why}`;
  }
  return s.client_id_set ? `Not signed in.${why}` : `Not signed in. Set ${clientId} in Settings first.${why}`;
}
function SignIn(props) {
  const { plugin, ctx, seen, changed } = props;
  const { id } = plugin;
  const [status, setStatus] = useState7(null);
  const pending = status?.state === "pending";
  const read2 = async () => {
    const reply = await ctx.api.read("plugin.oauthStatus", { id }).catch(() => null);
    if (reply) setStatus(reply.result);
    return reply?.result;
  };
  useEffect5(() => void read2(), [id, seen]);
  useEffect5(() => {
    if (!pending) return;
    const timer = setInterval(async () => {
      const now = await read2();
      if (!now || now.state === "pending") return;
      clearInterval(timer);
      if (now.state === "signed_in") {
        showToast5(`Signed in to ${id}. The plugin restarts.`);
      }
      changed();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [pending]);
  const signIn = async () => {
    const started = await ctx.run("plugin.oauthStart", { id });
    if (started) window.open(started.url, "_blank", "noopener,noreferrer");
    await read2();
  };
  const signOut = async () => {
    const sure = await confirmDialog4({
      title: `Sign out of ${id}?`,
      content: [
        `The stored tokens are deleted. ${id} restarts and fails until you sign in again.`
      ],
      label: "Sign out"
    });
    if (!sure) return;
    const done = await ctx.run("plugin.oauthSignOut", { id });
    if (done === void 0) return;
    await read2();
    changed();
  };
  return /* @__PURE__ */ jsxs9("section", { "aria-label": `Sign in of ${id}`, children: [
    /* @__PURE__ */ jsx10("h3", { children: "Sign in" }),
    /* @__PURE__ */ jsx10("p", { className: "px-muted", role: "status", "data-testid": `oauth-status-${id}`, children: status && statusLine(status, plugin.oauth?.client_id_config ?? "") }),
    /* @__PURE__ */ jsxs9("div", { className: "pt-tools", children: [
      /* @__PURE__ */ jsx10(Write, { primary: true, label: `Sign in ${id}`, onClick: signIn, children: status?.state === "signed_in" ? "Sign in again" : "Sign in" }),
      status?.state === "signed_in" && /* @__PURE__ */ jsx10(Write, { label: `Sign out ${id}`, onClick: signOut, children: "Sign out" }),
      pending && status.url && /* @__PURE__ */ jsx10(
        "a",
        {
          href: status.url,
          target: "_blank",
          rel: "noopener noreferrer",
          "data-testid": `oauth-link-${id}`,
          children: "Open the sign-in page"
        }
      )
    ] })
  ] });
}
function Secrets(props) {
  const { plugin, ctx, refetch } = props;
  const loader = useTabLoader(props, async () => {
    const reply = await ctx.api.read("secret.list");
    return { rev: reply.rev, result: reply.result.secrets };
  });
  return /* @__PURE__ */ jsxs9("section", { "aria-label": `Secrets of ${plugin.id}`, children: [
    /* @__PURE__ */ jsx10("h3", { children: "Secrets" }),
    /* @__PURE__ */ jsx10(Loaded, { loader, children: (listed) => /* @__PURE__ */ jsx10("ul", { className: "pt-list", children: secretRows(plugin.secrets ?? [], listed).map((row) => /* @__PURE__ */ jsx10(
      SecretRow,
      {
        label: row.label,
        secret: { ...listed.find((s) => s.name === row.name), ...row },
        ctx,
        required: row.required,
        usedBy: [plugin.id],
        onChanged: () => Promise.all([loader.refetch(), refetch()])
      },
      row.name
    )) }) }),
    plugin.secrets?.filter((s) => s.named).map((s) => /* @__PURE__ */ jsx10(
      AddSecret,
      {
        base: s.name,
        taken: plugin.secrets?.map((t) => t.name) ?? [],
        ctx,
        onAdded: () => Promise.all([loader.refetch(), refetch()])
      },
      s.name
    ))
  ] });
}
function AddSecret(props) {
  const { base, taken, ctx, onAdded } = props;
  const [problem, setProblem] = useState7("");
  const add = async (form) => {
    const field = (name2) => form.elements.namedItem(name2);
    const label = field("label").value.trim();
    const name = `${base}_${label}`;
    if (!/^[a-z][a-z0-9_]*$/.test(label) || name.length > 64) {
      return setProblem(
        "Use lowercase letters, digits and _, starting with a letter."
      );
    }
    if (taken.includes(name)) {
      return setProblem(`${label} is already there. Press Replace on it.`);
    }
    if (field("value").value === "") return setProblem("Paste the value.");
    setProblem("");
    const args = { name, value: field("value").value };
    let done;
    try {
      done = await ctx.run("secret.set", args, { thing: `Secret ${name}` });
    } finally {
      field("value").value = "";
      args.value = "";
    }
    if (done === void 0) return;
    form.reset();
    await onAdded();
  };
  return /* @__PURE__ */ jsxs9(
    "form",
    {
      className: "pt-entry",
      "aria-label": `Add another ${base}`,
      onSubmit: (e) => {
        e.preventDefault();
        void add(e.currentTarget);
      },
      children: [
        /* @__PURE__ */ jsx10(
          "input",
          {
            name: "label",
            placeholder: "name, such as work",
            autoComplete: "off",
            "aria-label": `Name of another ${base}`
          }
        ),
        /* @__PURE__ */ jsx10(
          "input",
          {
            name: "value",
            type: "password",
            placeholder: "value",
            autoComplete: "off",
            "aria-label": `Value of another ${base}`
          }
        ),
        /* @__PURE__ */ jsx10("button", { type: "submit", "data-px-write": "", "aria-label": `Add ${base}`, children: "Add" }),
        problem && /* @__PURE__ */ jsx10("span", { role: "alert", children: problem })
      ]
    }
  );
}

// src/settings/plugins.tsx
import { Fragment as Fragment7, jsx as jsx11, jsxs as jsxs10 } from "./react.js";
var KINDS = [
  ["integration", "Integrations"],
  ["host", "Agent hosts"],
  ["runtime", "Agent runtimes"]
];
var tone = (state) => state === "ready" ? "ok" : state === "disabled" ? "off" : "warn";
function PluginRow(props) {
  const { plugin, ctx, refetch } = props;
  const [open, setOpen] = useState8(false);
  const [opened, setOpened] = useState8(false);
  const { id, state } = plugin;
  const off = state === "disabled";
  const run = async (command) => {
    await ctx.run(command, { id }, { thing: `Plugin ${id}` });
    await refetch();
  };
  const action = (label, command, primary = false) => /* @__PURE__ */ jsx11(
    Write,
    {
      label: `${label} ${id}`,
      primary,
      onClick: () => run(command),
      children: label
    }
  );
  return /* @__PURE__ */ jsxs10("li", { className: "pt-item", "data-off": off ? "" : void 0, children: [
    /* @__PURE__ */ jsxs10("div", { className: "pt-line", children: [
      /* @__PURE__ */ jsxs10("div", { className: "pt-what", children: [
        /* @__PURE__ */ jsx11("b", { children: refSystem(id.replace(/^(integration|host|runtime)-/, "")) }),
        /* @__PURE__ */ jsxs10("span", { className: "px-muted", children: [
          /* @__PURE__ */ jsx11("code", { children: id }),
          " ",
          [plugin.version, pluginNote(plugin)].filter(Boolean).join(" \xB7 ")
        ] })
      ] }),
      /* @__PURE__ */ jsx11(State, { tone: tone(state), children: state }),
      /* @__PURE__ */ jsxs10("div", { className: "pt-tools", children: [
        hasSettings(plugin) && /* @__PURE__ */ jsx11(
          "button",
          {
            type: "button",
            "aria-label": `Settings of ${id}`,
            "aria-expanded": open,
            onClick: () => {
              setOpen(!open);
              setOpened(true);
            },
            children: "Settings"
          }
        ),
        off ? action("Enable", "plugin.enable", true) : /* @__PURE__ */ jsxs10(Fragment7, { children: [
          action("Restart", "plugin.restart"),
          action("Disable", "plugin.disable")
        ] })
      ] })
    ] }),
    (plugin.last_error || plugin.crashes_10m > 0 || !!plugin.problems?.length) && /* @__PURE__ */ jsxs10("div", { className: "pt-trouble", children: [
      plugin.problems?.map((problem) => /* @__PURE__ */ jsx11("p", { children: problem }, problem)),
      plugin.last_error && /* @__PURE__ */ jsxs10("p", { children: [
        "last error: ",
        plugin.last_error
      ] }),
      /* @__PURE__ */ jsxs10("p", { children: [
        "log: ",
        /* @__PURE__ */ jsx11("code", { children: logPath(id) }),
        " ",
        /* @__PURE__ */ jsx11(Copy, { text: logPath(id), label: `Copy log path of ${id}` })
      ] })
    ] }),
    opened && /* @__PURE__ */ jsx11("div", { hidden: !open, children: /* @__PURE__ */ jsx11(
      PluginSettings,
      {
        ...props,
        restart: () => run("plugin.restart"),
        open
      }
    ) })
  ] });
}
function Packages(props) {
  const { ctx, packages, refetch } = props;
  const remove = async (pkg) => {
    const sure = await confirmDialog5({
      title: `Remove ${pkg.id}?`,
      content: [
        `Plugins: ${pkg.plugins.join(", ") || "none"}.`,
        `Secrets: ${pkg.secrets.join(", ") || "none"}.`
      ],
      label: "Remove"
    });
    if (!sure) return;
    await ctx.run("package.remove", { id: pkg.id });
    await refetch();
  };
  return /* @__PURE__ */ jsx11(
    Panel,
    {
      title: "Packages",
      note: "Plugins, skills and job types from somewhere else.",
      tools: /* @__PURE__ */ jsx11(Write, { onClick: () => addPackage(ctx, () => void refetch()), children: "Add package\u2026" }),
      children: packages.length === 0 ? /* @__PURE__ */ jsx11("p", { className: "px-muted", children: "No packages are installed." }) : /* @__PURE__ */ jsx11("ul", { className: "pt-list", children: packages.map((pkg) => /* @__PURE__ */ jsx11("li", { className: "pt-item", children: /* @__PURE__ */ jsxs10("div", { className: "pt-line", children: [
        /* @__PURE__ */ jsxs10("div", { className: "pt-what", children: [
          /* @__PURE__ */ jsx11("b", { children: pkg.id }),
          /* @__PURE__ */ jsx11("span", { className: "px-muted", children: [
            pkg.version,
            pkg.source,
            plural(pkg.plugins.length, "plugin"),
            plural(pkg.secrets.length, "secret")
          ].join(" \xB7 ") })
        ] }),
        /* @__PURE__ */ jsx11("div", { className: "pt-tools", children: /* @__PURE__ */ jsx11(Write, { label: `Remove ${pkg.id}`, onClick: () => remove(pkg), children: "Remove" }) })
      ] }) }, pkg.id)) })
    }
  );
}
function Plugins(props) {
  const { ctx } = props;
  const loader = useTabLoader(
    props,
    async () => {
      const [plugins, packages] = await Promise.all([
        ctx.api.read("plugin.list"),
        ctx.api.read("package.list")
      ]);
      return {
        rev: Math.max(plugins.rev, packages.rev),
        result: {
          plugins: plugins.result.plugins,
          packages: packages.result.packages
        }
      };
    },
    /^(schedule\.run|plugin\.state|config\.changed)$/
  );
  return /* @__PURE__ */ jsxs10(Fragment7, { children: [
    /* @__PURE__ */ jsx11(Slot, { of: "errors", make: loadErrorList }),
    /* @__PURE__ */ jsx11(Loaded, { loader, children: ({ plugins, packages }) => /* @__PURE__ */ jsxs10(Fragment7, { children: [
      KINDS.map(([kind, title]) => {
        const own = plugins.filter((p) => p.interface === kind).sort(
          (a, b) => Number(a.state === "disabled") - Number(b.state === "disabled")
        );
        return own.length > 0 && /* @__PURE__ */ jsx11(Panel, { title, children: /* @__PURE__ */ jsx11("ul", { className: "pt-list", children: own.map((p) => /* @__PURE__ */ jsx11(
          PluginRow,
          {
            ...props,
            plugin: p,
            refetch: loader.refetch
          },
          p.id
        )) }) }, kind);
      }),
      /* @__PURE__ */ jsx11(Packages, { ...props, packages, refetch: loader.refetch })
    ] }) })
  ] });
}

// src/settings/policy.tsx
import { useId as useId2, useState as useState10 } from "./react.js";
import { refSystem as refSystem2 } from "/assets/card/refs.js";
import {
  actionModes,
  confirmLines,
  inheritedMode,
  loosening,
  loosens,
  MODES as MODES2,
  policyArgs,
  ruleExpired,
  TRUST,
  withRule as withRule2
} from "/assets/settings-data.js";

// src/settings/rule-form.tsx
import { useState as useState9 } from "./react.js";
import { createRoot } from "./react.js";
import {
  confirmDialog as confirmDialog6,
  openDialog
} from "/assets/dialog.js";
import {
  ruleConfirmLine,
  ruleLoosens,
  withRule
} from "/assets/settings-data.js";

// src/settings/rule.ts
var ACTIONS = {
  "ci.rerun": ["Rerun CI", "CI runs", "rerun"],
  comment: ["Comment", "Comments", "posted"],
  "comment.add": ["Comment on an issue", "Comments", "posted"],
  "issue.close": ["Close an issue", "Issues", "closed"],
  "issue.create": ["Create an issue", "Issues", "created"],
  "issue.edit": ["Edit an issue", "Issue edits", "made"],
  "issue.link": ["Link two issues", "Issue links", "made"],
  "issue.reopen": ["Reopen an issue", "Issues", "reopened"],
  "issue.transition": ["Move an issue", "Status changes", "made"],
  "message.post": ["Post a message", "Messages", "posted"],
  "message.reply": ["Reply in a thread", "Replies", "posted"],
  "page.create": ["Create a page", "Pages", "created"],
  "page.update": ["Update a page", "Edits", "made"],
  "pr.create": ["Open a pull request", "Pull requests", "opened"],
  "pr.merge": ["Merge a pull request", "Pull requests", "merged"],
  push: ["Push a branch", "Commits", "pushed"],
  review: ["Review a pull request", "Reviews", "posted"]
};
var FIELDS = {
  repo: ["Repository", "in", "repository"],
  head: ["From branch", "from", "branch"],
  base: ["Into branch", "into", "branch"],
  branch: ["Branch", "on", "branch"],
  event: ["Verdict", "with", "verdict"],
  key: ["Issue key", "on", "issue"],
  project: ["Project", "in", "project"],
  type: ["Type", "of", "type"],
  to: ["New status", "to", "status"],
  channel: ["Channel", "in", "channel"],
  space: ["Space", "in", "space"],
  id: ["Page id", "on", "page"]
};
var CONDITIONS = {
  plexus_worktree: "Plexus made the branch's worktree for the same job",
  pushed_by_job: "the same job pushed the branch before"
};
var REQUIRE = {
  push: ["plexus_worktree", "pushed_by_job"],
  "pr.create": ["pushed_by_job"]
};
var actionLabel = (action) => ACTIONS[action] ? `${ACTIONS[action][0]} (${action})` : action;
var fieldLabel = (field) => FIELDS[field]?.[0] ?? field;
var textOf = (list) => (list ?? []).join(", ");
function dayOf(time) {
  const at = new Date(time ?? "");
  if (Number.isNaN(at.getTime())) return "";
  const two = (n) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}
var draftOf = (rule, action) => ({
  action: rule?.action ?? action,
  target: Object.fromEntries(
    Object.entries(rule?.target ?? {}).map(([k, globs]) => [k, textOf(globs)])
  ),
  jobs: textOf(rule?.jobs),
  until: dayOf(rule?.until),
  name: rule?.name ?? null,
  require: rule?.require ?? []
});
function targetFields(action, before, schemas) {
  const { required = [], properties = {} } = schemas[action] ?? {};
  const held = Object.keys(before?.target ?? {}).filter(
    (k) => action === before?.action || k in properties
  );
  return [.../* @__PURE__ */ new Set([...required.filter((k) => k in FIELDS), ...held])];
}
var conditions = (action, before) => [
  .../* @__PURE__ */ new Set([
    ...REQUIRE[action] ?? [],
    ...action === before?.action && before.require || []
  ])
];
function listOf(text = "", was) {
  if (was && text === textOf(was)) return was;
  const list = text.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length > 0 ? list : void 0;
}
function defaultName(rule, others) {
  const about = Object.values(rule.target ?? {})[0]?.[0] ?? "";
  const word = about.split(/[^\w-]+/).filter(Boolean);
  const name = [...rule.action.split("."), ...word.slice(-1)].join("-");
  let free = name;
  for (let n = 2; others.includes(free); n++) free = `${name}-${n}`;
  return free;
}
function ruleOf(draft, before, schemas, others) {
  const { action } = draft;
  const fields = targetFields(action, before, schemas);
  const names = /* @__PURE__ */ new Set([...Object.keys(before?.target ?? {}), ...fields]);
  const target = {};
  for (const name of names) {
    const globs = listOf(draft.target[name], before?.target?.[name]);
    if (globs && fields.includes(name)) target[name] = globs;
  }
  const jobs = listOf(draft.jobs, before?.jobs);
  let until = before?.until;
  if (draft.until !== dayOf(until)) {
    until = draft.until ? `${(/* @__PURE__ */ new Date(`${draft.until}T23:59:59`)).toISOString().slice(0, 19)}Z` : void 0;
  }
  const require2 = conditions(action, before).filter(
    (c) => draft.require.includes(c)
  );
  const rest = {
    action,
    ...(before?.target || Object.keys(target).length > 0) && { target },
    ...jobs && { jobs },
    ...until !== void 0 && { until },
    ...(before?.require || require2.length > 0) && { require: require2 }
  };
  return { name: draft.name?.trim() ?? defaultName(rest, others), ...rest };
}
function ruleProblem(rule, others) {
  if (rule.name === "") return "The rule needs a name";
  if (others.includes(rule.name)) {
    return `Another rule is already named ${rule.name}`;
  }
  return null;
}
var either = (list, noun) => list ? list.join(" or ") || `no ${noun}` : `any ${noun}`;
function sayRule(rule, fields) {
  const [, what, done] = ACTIONS[rule.action] ?? [
    "",
    `${rule.action} actions`,
    "sent"
  ];
  const where = fields.map((k) => {
    const [, word, noun] = FIELDS[k] ?? ["", `with ${k}`, k];
    return ` ${word} ${either(rule.target?.[k], noun)}`;
  });
  const only = (rule.require ?? []).map((c) => CONDITIONS[c] ?? c);
  return [
    `${what}${where.join("")} will be ${done} without asking you`,
    `for ${rule.jobs?.length ? "job " : ""}${either(rule.jobs, "job")}`,
    ...only.length > 0 ? [`only if ${only.join(" and ")}`] : [],
    ...rule.until ? [`until ${dayOf(rule.until)}`] : []
  ].join(", ");
}

// src/settings/rule-form.tsx
import { jsx as jsx12, jsxs as jsxs11 } from "./react.js";
var askLoosening = (lines) => confirmDialog6({
  title: "Loosen send policy?",
  content: lines,
  label: "Confirm"
});
function openRule(props) {
  const { outlet, index } = props;
  const el = document.createElement("div");
  const root = createRoot(el);
  const dialog = openDialog({
    title: index === null ? "Send without approval" : `Edit rule ${outlet.auto_when?.[index]?.name}`,
    content: [el],
    onClose: () => root.unmount()
  });
  root.render(/* @__PURE__ */ jsx12(RuleForm, { ...props, close: dialog.close }));
}
var Field = (props) => {
  const { label, ...input } = props;
  return /* @__PURE__ */ jsxs11("label", { className: "px-field", children: [
    /* @__PURE__ */ jsx12("span", { children: label }),
    /* @__PURE__ */ jsx12("input", { spellCheck: false, ...input })
  ] });
};
function RuleForm(props) {
  const { ctx, outlet, actions, index, saved, close } = props;
  const { schemas } = outlet;
  const rules = outlet.auto_when ?? [];
  const before = index === null ? null : rules[index] ?? null;
  const others = rules.filter((_, i) => i !== index).map((r) => r.name);
  const [draft, setDraft] = useState9(() => draftOf(before, actions[0] ?? ""));
  const [error, setError] = useState9("");
  const set = (change) => setDraft({ ...draft, ...change });
  const { action } = draft;
  const fields = targetFields(action, before, schemas);
  const rule = ruleOf(draft, before, schemas, others);
  const save = async (form) => {
    const problem = form.checkValidity() ? ruleProblem(rule, others) : "Until is not a full date";
    setError(problem ?? "");
    if (problem) return;
    const line = ruleConfirmLine(outlet.outlet, rule);
    if (ruleLoosens(before, rule) && !await askLoosening([line])) return;
    const args = {
      outlet: outlet.outlet,
      auto_when: withRule(rules, index, rule)
    };
    if (await ctx.run("policy.set", args) === void 0) return;
    close();
    saved();
  };
  return /* @__PURE__ */ jsxs11(
    "form",
    {
      noValidate: true,
      onSubmit: (e) => {
        e.preventDefault();
        void save(e.currentTarget);
      },
      children: [
        /* @__PURE__ */ jsxs11("label", { className: "px-field", children: [
          /* @__PURE__ */ jsx12("span", { children: "Action" }),
          /* @__PURE__ */ jsx12(
            "select",
            {
              value: action,
              onChange: (e) => set({ action: e.target.value }),
              children: [.../* @__PURE__ */ new Set([...actions, action])].map((a) => /* @__PURE__ */ jsx12("option", { value: a, children: actionLabel(a) }, a))
            }
          )
        ] }),
        fields.length > 0 && /* @__PURE__ */ jsx12("div", { className: "pt-rule-row", children: fields.map((k) => /* @__PURE__ */ jsx12(
          Field,
          {
            label: fieldLabel(k),
            value: draft.target[k] ?? "",
            onChange: (e) => set({ target: { ...draft.target, [k]: e.target.value } })
          },
          k
        )) }),
        /* @__PURE__ */ jsxs11("p", { className: "pt-rule-hint px-muted", children: [
          "Empty means any. ",
          /* @__PURE__ */ jsx12("code", { children: "*" }),
          " stands for one part of a name, as in",
          " ",
          /* @__PURE__ */ jsx12("code", { children: "my-org/*" }),
          "; ",
          /* @__PURE__ */ jsx12("code", { children: "**" }),
          " also crosses a ",
          /* @__PURE__ */ jsx12("code", { children: "/" }),
          ". Put a comma between several."
        ] }),
        conditions(action, before).map((c) => /* @__PURE__ */ jsxs11("label", { className: "pt-check", children: [
          /* @__PURE__ */ jsx12(
            "input",
            {
              type: "checkbox",
              checked: draft.require.includes(c),
              onChange: (e) => set({
                require: e.target.checked ? [...draft.require, c] : draft.require.filter((r) => r !== c)
              })
            }
          ),
          "Only if ",
          CONDITIONS[c] ?? c
        ] }, c)),
        /* @__PURE__ */ jsxs11("details", { className: "pt-rule-more", children: [
          /* @__PURE__ */ jsxs11("summary", { children: [
            "More limits ",
            /* @__PURE__ */ jsx12("small", { className: "px-muted", children: "(jobs, end date, name)" })
          ] }),
          /* @__PURE__ */ jsx12(
            Field,
            {
              label: "Only for these jobs",
              placeholder: "any job",
              value: draft.jobs,
              onChange: (e) => set({ jobs: e.target.value })
            }
          ),
          /* @__PURE__ */ jsxs11("div", { className: "pt-rule-row", children: [
            /* @__PURE__ */ jsx12(
              Field,
              {
                label: "Until",
                type: "date",
                value: draft.until,
                onChange: (e) => set({ until: e.target.value })
              }
            ),
            /* @__PURE__ */ jsx12(
              Field,
              {
                label: "Rule name",
                value: draft.name ?? rule.name,
                onChange: (e) => set({ name: e.target.value })
              }
            )
          ] })
        ] }),
        /* @__PURE__ */ jsxs11("p", { className: "pt-rule-say", "aria-live": "polite", children: [
          sayRule(rule, fields),
          "."
        ] }),
        /* @__PURE__ */ jsx12("p", { className: "px-warn-text", role: "alert", children: error }),
        /* @__PURE__ */ jsxs11("div", { className: "px-actions", children: [
          /* @__PURE__ */ jsx12("button", { type: "submit", className: "px-primary", "data-px-write": "", children: before ? "Save" : "Add rule" }),
          /* @__PURE__ */ jsx12("button", { type: "button", onClick: close, children: "Cancel" })
        ] })
      ]
    }
  );
}

// src/settings/policy.tsx
import { Fragment as Fragment8, jsx as jsx13, jsxs as jsxs12 } from "./react.js";
var ModeSelect = (props) => /* @__PURE__ */ jsxs12(
  "select",
  {
    id: props.id,
    "aria-label": props.label,
    "data-mode": props.value || props.inherit,
    value: props.value,
    onChange: (e) => props.onChange(e.target.value),
    children: [
      props.inherit && /* @__PURE__ */ jsxs12("option", { value: "", children: [
        "inherit (",
        props.inherit,
        ")"
      ] }),
      props.modes.map((m) => /* @__PURE__ */ jsx13("option", { children: m }, m))
    ]
  }
);
var Heads = ({ names }) => /* @__PURE__ */ jsx13("thead", { children: /* @__PURE__ */ jsx13("tr", { children: names.map((n) => /* @__PURE__ */ jsx13("th", { children: n }, n)) }) });
var Group = (props) => (
  // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a frame
  /* @__PURE__ */ jsxs12("div", { className: "pt-group", role: "group", "aria-label": props.name, children: [
    /* @__PURE__ */ jsxs12("header", { children: [
      /* @__PURE__ */ jsx13("h3", { children: props.title }),
      props.empty && /* @__PURE__ */ jsx13("p", { className: "px-muted", children: props.empty }),
      props.tools
    ] }),
    props.children
  ] })
);
function Projects(props) {
  const { outlet, actions, projects, ctx, refetch } = props;
  const [picked, setPicked] = useState10({ project: "", action: "", mode: "" });
  const project = picked.project || (projects[0]?.id ?? "");
  const action = picked.action || (actions[0] ?? "");
  const modes = actionModes(outlet, action);
  const mode = modes.find((m) => m === picked.mode) ?? modes[0];
  const change = async (id, name, next) => {
    const shared = outlet.actions[name] ?? inheritedMode(outlet, name);
    const was = outlet.projects?.[id]?.[name] ?? shared;
    const now = next ?? shared;
    if (loosens(was, now)) {
      const moved = { outlet: outlet.outlet, action: name, from: was, to: now };
      const line = `Project ${id}: ${confirmLines([moved])[0]}`;
      if (!await askLoosening([line])) return;
    }
    await ctx.run("policy.set", {
      outlet: outlet.outlet,
      project: id,
      actions: { [name]: next }
    });
    await refetch();
  };
  const rows = Object.entries(outlet.projects ?? {}).flatMap(
    ([id, set]) => Object.entries(set).map(([name, m]) => ({ id, name, m }))
  );
  const title = (id) => projects.find((p) => p.id === id)?.title ?? id;
  return /* @__PURE__ */ jsxs12(
    Group,
    {
      name: `Projects ${outlet.outlet}`,
      title: "Different for a project",
      empty: rows.length === 0 && "Every project uses the modes above.",
      children: [
        rows.length > 0 && /* @__PURE__ */ jsxs12("table", { children: [
          /* @__PURE__ */ jsx13(Heads, { names: ["Project", "Action", "Mode", ""] }),
          /* @__PURE__ */ jsx13("tbody", { children: rows.map(({ id, name, m }) => /* @__PURE__ */ jsxs12("tr", { children: [
            /* @__PURE__ */ jsx13("td", { children: title(id) }),
            /* @__PURE__ */ jsx13("td", { children: /* @__PURE__ */ jsx13("code", { children: name }) }),
            /* @__PURE__ */ jsx13("td", { children: m }),
            /* @__PURE__ */ jsx13("td", { children: /* @__PURE__ */ jsx13(
              Write,
              {
                label: `Remove ${name} for ${title(id)}`,
                onClick: () => change(id, name, null),
                children: "Remove"
              }
            ) })
          ] }, `${id} ${name}`)) })
        ] }),
        projects.length > 0 && actions.length > 0 && /* @__PURE__ */ jsxs12("div", { className: "pt-tools", children: [
          /* @__PURE__ */ jsx13(
            "select",
            {
              "aria-label": `Project for ${outlet.outlet}`,
              value: project,
              onChange: (e) => setPicked({ ...picked, project: e.target.value }),
              children: projects.map((p) => /* @__PURE__ */ jsx13("option", { value: p.id, children: p.title }, p.id))
            }
          ),
          /* @__PURE__ */ jsx13(
            "select",
            {
              "aria-label": `Project action for ${outlet.outlet}`,
              value: action,
              onChange: (e) => setPicked({ ...picked, action: e.target.value }),
              children: actions.map((a) => /* @__PURE__ */ jsx13("option", { children: a }, a))
            }
          ),
          /* @__PURE__ */ jsx13(
            ModeSelect,
            {
              label: `Project mode for ${outlet.outlet}`,
              modes,
              value: mode,
              onChange: (m) => setPicked({ ...picked, mode: m })
            }
          ),
          /* @__PURE__ */ jsx13(Write, { onClick: () => change(project, action, mode), children: "+ Add for project" })
        ] })
      ]
    }
  );
}
var orAny = (list) => list?.length ? list.join(", ") : "any";
function Rules({ outlet, actions, ctx, refetch }) {
  const rules = outlet.auto_when ?? [];
  const now = /* @__PURE__ */ new Date();
  const edit = (index) => openRule({ ctx, outlet, actions, index, saved: () => void refetch() });
  const remove = async (index) => {
    await ctx.run("policy.set", {
      outlet: outlet.outlet,
      auto_when: withRule2(rules, index, null)
    });
    await refetch();
  };
  return /* @__PURE__ */ jsx13(
    Group,
    {
      name: `Rules ${outlet.outlet}`,
      title: "Send without approval when",
      empty: rules.length === 0 && "No rules.",
      tools: /* @__PURE__ */ jsx13(Write, { disabled: actions.length === 0, onClick: () => edit(null), children: "+ Add rule" }),
      children: rules.length > 0 && /* @__PURE__ */ jsxs12("table", { children: [
        /* @__PURE__ */ jsx13(
          Heads,
          {
            names: ["Name", "Action", "Target", "Jobs", "Until", "Require", ""]
          }
        ),
        /* @__PURE__ */ jsx13("tbody", { children: rules.map((rule, i) => /* @__PURE__ */ jsxs12("tr", { children: [
          /* @__PURE__ */ jsx13("td", { children: rule.name }),
          /* @__PURE__ */ jsx13("td", { children: /* @__PURE__ */ jsx13("code", { children: rule.action }) }),
          /* @__PURE__ */ jsx13("td", { children: Object.entries(rule.target ?? {}).map(([field, globs]) => `${field}: ${orAny(globs)}`).join("; ") || "any" }),
          /* @__PURE__ */ jsx13("td", { children: orAny(rule.jobs) }),
          /* @__PURE__ */ jsxs12("td", { children: [
            rule.until ?? "none",
            ruleExpired(rule, now) && /* @__PURE__ */ jsx13("span", { className: "px-warn-text", children: " expired" })
          ] }),
          /* @__PURE__ */ jsx13("td", { children: rule.require?.length ? orAny(rule.require) : "none" }),
          /* @__PURE__ */ jsx13("td", { children: /* @__PURE__ */ jsxs12("div", { className: "pt-tools", children: [
            /* @__PURE__ */ jsx13(
              Write,
              {
                label: `Edit rule ${rule.name}`,
                onClick: () => edit(i),
                children: "Edit"
              }
            ),
            /* @__PURE__ */ jsx13(
              Write,
              {
                label: `Remove rule ${rule.name}`,
                onClick: () => remove(i),
                children: "Remove"
              }
            )
          ] }) })
        ] }, rule.name)) })
      ] })
    }
  );
}
var NO_EDITS = { actions: {} };
function OutletPanel(props) {
  const { outlet, actions, ctx, refetch } = props;
  const [edits, setEdits] = useState10(NO_EDITS);
  const id = useId2();
  const modes = { ...outlet.actions, ...edits.actions };
  const draft = {
    ...outlet,
    mode: edits.mode ?? outlet.mode,
    chat_approval: edits.chat ?? outlet.chat_approval,
    actions: Object.fromEntries(
      Object.entries(modes).filter(([, m]) => m)
    )
  };
  const args = policyArgs(outlet, draft);
  const changed = draft.mode !== outlet.mode || draft.chat_approval !== outlet.chat_approval || Object.keys(args.actions).length > 0;
  const save = async () => {
    const looser = loosening(outlet, draft, actions);
    if (looser.length > 0 && !await askLoosening(confirmLines(looser))) {
      return;
    }
    if (await ctx.run("policy.set", args) === void 0) return;
    await refetch();
    setEdits((now) => now === edits ? NO_EDITS : now);
  };
  return /* @__PURE__ */ jsxs12(
    Panel,
    {
      name: `Outlet ${outlet.outlet}`,
      title: refSystem2(outlet.outlet),
      note: TRUST[draft.mode],
      tools: /* @__PURE__ */ jsxs12(Fragment8, { children: [
        /* @__PURE__ */ jsx13("label", { htmlFor: `${id}-mode`, children: "Mode" }),
        /* @__PURE__ */ jsx13(
          ModeSelect,
          {
            id: `${id}-mode`,
            label: "Mode",
            modes: MODES2,
            value: draft.mode,
            onChange: (mode) => setEdits({ ...edits, mode })
          }
        ),
        /* @__PURE__ */ jsx13(Write, { primary: true, disabled: !changed, onClick: save, children: "Save" })
      ] }),
      children: [
        actions.length > 0 && /* @__PURE__ */ jsx13("ul", { className: "pt-actions", children: actions.map((name) => {
          const own = draft.actions[name];
          const inherit = inheritedMode(draft, name);
          const now = own ?? inherit;
          return /* @__PURE__ */ jsxs12("li", { children: [
            /* @__PURE__ */ jsx13("code", { children: name }),
            /* @__PURE__ */ jsx13(
              ModeSelect,
              {
                label: `Mode for ${name}`,
                modes: actionModes(outlet, name),
                inherit,
                value: own ?? "",
                onChange: (mode) => setEdits({
                  ...edits,
                  actions: { ...edits.actions, [name]: mode }
                })
              }
            ),
            (own || now !== draft.mode) && /* @__PURE__ */ jsx13("small", { className: "px-muted", children: TRUST[now] })
          ] }, name);
        }) }),
        /* @__PURE__ */ jsxs12("label", { className: "pt-check", children: [
          /* @__PURE__ */ jsx13(
            "input",
            {
              type: "checkbox",
              checked: draft.chat_approval,
              onChange: (e) => setEdits({ ...edits, chat: e.target.checked })
            }
          ),
          "Chat approval",
          /* @__PURE__ */ jsx13("span", { className: draft.chat_approval ? "px-warn-text" : "px-muted", children: draft.chat_approval ? "\u26A0 an agent's report of your words approves sends" : "Off: you approve in the dashboard" })
        ] }),
        /* @__PURE__ */ jsx13(Projects, { ...props }),
        /* @__PURE__ */ jsx13(Rules, { ...props })
      ]
    }
  );
}
function Policy(props) {
  const { ctx } = props;
  const [all, setAll] = useState10(false);
  const loader = useTabLoader(
    props,
    async () => {
      const items = (name, args, key) => ctx.api.read(name, args).then((r) => r.result[key]).catch(() => []);
      const [policy, plugins, projects] = await Promise.all([
        ctx.api.read("policy.show"),
        items("plugin.list", {}, "plugins"),
        items("job.list", { type: "project", limit: 200 }, "items")
      ]);
      const off = new Set(
        plugins.filter((p) => p.state === "disabled").map((p) => p.id)
      );
      const outlets = await Promise.all(
        policy.result.outlets.map(async (o) => ({
          ...o,
          off: off.has(`integration-${o.outlet}`),
          schemas: Object.fromEntries(
            (await items(
              "outbox.catalog",
              { integration: o.outlet },
              "actions"
            )).map((a) => [
              a.action,
              a.target_schema
            ])
          )
        }))
      );
      return { rev: policy.rev, result: { outlets, projects } };
    },
    /^(config\.changed|plugin\.state)$/
  );
  return /* @__PURE__ */ jsx13(Loaded, { loader, children: ({ outlets, projects }) => {
    const off = outlets.filter((o) => o.off);
    const auto = outlets.filter((o) => o.mode === "auto" && !o.off);
    const shown = all ? outlets : outlets.filter((o) => !o.off);
    return /* @__PURE__ */ jsxs12(Fragment8, { children: [
      auto.length > 0 && /* @__PURE__ */ jsxs12("div", { className: "pt-warning", role: "alert", children: [
        "\u26A0 Actions on ",
        auto.map((o) => o.outlet).join(", "),
        " are sent without approval: the outlet's mode is auto."
      ] }),
      shown.map((o) => /* @__PURE__ */ jsx13(
        OutletPanel,
        {
          outlet: o,
          actions: [
            .../* @__PURE__ */ new Set([
              ...Object.keys(o.schemas),
              ...Object.keys(o.actions)
            ])
          ].sort(),
          projects,
          ctx,
          refetch: loader.refetch
        },
        o.outlet
      )),
      shown.length === 0 && /* @__PURE__ */ jsx13("p", { className: "px-muted", children: "No integration that sends is on." }),
      off.length > 0 && !all && /* @__PURE__ */ jsxs12("p", { className: "pt-more px-muted", children: [
        "Turned off: ",
        off.map((o) => refSystem2(o.outlet)).join(", "),
        " ",
        /* @__PURE__ */ jsx13("button", { type: "button", onClick: () => setAll(true), children: "Show" })
      ] }),
      /* @__PURE__ */ jsx13("p", { className: "px-muted", children: "Send policy is stored in plexus.yaml in the config folder. Agents cannot change it; an agent's proposal to change it needs your approval." })
    ] });
  } });
}

// src/settings/proposals.tsx
import { useEffect as useEffect6, useState as useState11 } from "./react.js";
import { confirmDialog as confirmDialog7 } from "/assets/dialog.js";
import { shortId } from "/assets/dom.js";
import {
  AUTO_TEXT,
  EMPTY_PROPOSED,
  sortProposals,
  tierBadge
} from "/assets/proposals-data.js";
import { timeText } from "/assets/time.js";
import { Fragment as Fragment9, jsx as jsx14, jsxs as jsxs13 } from "./react.js";
var STATES = ["proposed", "applied", "rejected"];
var KEY = "proposals.custom";
function Row({ proposal: p }) {
  const { session, credential } = p.proposed_by;
  const tier = tierBadge(p);
  return /* @__PURE__ */ jsx14("li", { className: "pt-item", "data-proposal-row": p.id, children: /* @__PURE__ */ jsxs13("div", { className: "pt-line", children: [
    /* @__PURE__ */ jsxs13("div", { className: "pt-what", children: [
      /* @__PURE__ */ jsxs13("span", { children: [
        /* @__PURE__ */ jsx14("b", { children: p.reason }),
        " ",
        /* @__PURE__ */ jsx14("span", { className: `px-badge px-tier-${tier.toLowerCase()}`, children: tier })
      ] }),
      /* @__PURE__ */ jsxs13("span", { className: "px-muted pt-facts", children: [
        /* @__PURE__ */ jsx14("code", { children: p.name }),
        /* @__PURE__ */ jsx14("span", { children: plural(p.files.length, "file") }),
        /* @__PURE__ */ jsxs13("span", { children: [
          "job ",
          p.job
        ] }),
        p.run !== null && /* @__PURE__ */ jsxs13("span", { children: [
          "run ",
          p.run
        ] }),
        p.decision ? /* @__PURE__ */ jsxs13("span", { children: [
          p.state,
          " by ",
          p.decision.by === "policy" ? "policy" : "you"
        ] }) : /* @__PURE__ */ jsxs13("span", { children: [
          "proposed by",
          " ",
          session ? /* @__PURE__ */ jsxs13(Fragment9, { children: [
            "session ",
            /* @__PURE__ */ jsx14("a", { href: "#/sessions", children: shortId(session) })
          ] }) : credential
        ] }),
        p.commit && /* @__PURE__ */ jsxs13("span", { children: [
          "commit ",
          /* @__PURE__ */ jsx14("code", { children: p.commit.slice(0, 7) })
        ] }),
        /* @__PURE__ */ jsx14("time", { dateTime: p.created, title: p.created, children: timeText(p.created) })
      ] })
    ] }),
    /* @__PURE__ */ jsx14("a", { className: "px-button", href: `#/approvals/proposal:${p.id}`, children: p.state === "proposed" ? "Review" : "View" })
  ] }) });
}
function List(props) {
  const { ctx, state } = props;
  const loader = useTabLoader(
    props,
    () => ctx.api.read("config.listProposals", { state: [state], limit: 500 }),
    /^proposal\.state$/
  );
  return /* @__PURE__ */ jsx14(Loaded, { loader, children: ({ items }) => items.length > 0 ? /* @__PURE__ */ jsx14("ul", { className: "pt-list", children: sortProposals(items, state).map((p) => /* @__PURE__ */ jsx14(Row, { proposal: p }, p.id)) }) : /* @__PURE__ */ jsx14("p", { className: "px-muted", children: state === "proposed" ? EMPTY_PROPOSED : `No ${state} proposals.` }) });
}
function Proposals(props) {
  const { ctx } = props;
  const [state, setState] = useState11("proposed");
  const [mode, setMode] = useState11("ask");
  useEffect6(() => {
    void ctx.api.read("config.show", { key: KEY }).then((r) => setMode(r.result.values[KEY]?.value ?? "ask")).catch(() => {
    });
  }, [ctx]);
  const choose = async (value) => {
    if (value === "auto") {
      const sure = await confirmDialog7({
        title: "Apply custom proposals automatically?",
        content: [AUTO_TEXT],
        label: "Confirm"
      });
      if (!sure) return;
    }
    const done = await ctx.run("config.set", { key: KEY, value });
    if (done !== void 0) setMode(value);
  };
  return /* @__PURE__ */ jsxs13(Fragment9, { children: [
    /* @__PURE__ */ jsxs13(Panel, { children: [
      /* @__PURE__ */ jsx14(
        Setting,
        {
          id: "px-proposals-custom",
          label: "Custom proposals",
          help: "Changes to your own skills, instructions and job types.",
          children: /* @__PURE__ */ jsxs13(
            "select",
            {
              id: "px-proposals-custom",
              "data-px-write": "",
              value: mode,
              onChange: (e) => void choose(e.target.value),
              children: [
                /* @__PURE__ */ jsx14("option", { children: "ask" }),
                /* @__PURE__ */ jsx14("option", { children: "auto" })
              ]
            }
          )
        }
      ),
      mode === "auto" && /* @__PURE__ */ jsx14("p", { className: "px-warn-text", children: AUTO_TEXT })
    ] }),
    /* @__PURE__ */ jsxs13(Panel, { name: "Proposals", children: [
      /* @__PURE__ */ jsx14("div", { className: "pt-tabs", role: "tablist", children: STATES.map((s) => /* @__PURE__ */ jsx14(
        "button",
        {
          type: "button",
          role: "tab",
          "aria-selected": s === state,
          onClick: () => setState(s),
          children: s.charAt(0).toUpperCase() + s.slice(1)
        },
        s
      )) }),
      /* @__PURE__ */ jsx14(List, { ...props, state }, state)
    ] })
  ] });
}

// src/settings/upkeep.tsx
import { useRef as useRef5, useState as useState12 } from "./react.js";
import { openBackup } from "/assets/backup.js";
import { confirmDialog as confirmDialog8 } from "/assets/dialog.js";
import { timeText as timeText2 } from "/assets/time.js";
import { showToast as showToast6 } from "/assets/toasts.js";
import {
  sizeText,
  sortFindings,
  storageParts
} from "/assets/upkeep-data.js";
import { Fragment as Fragment10, jsx as jsx15, jsxs as jsxs14 } from "./react.js";
var NumberInput = (props) => /* @__PURE__ */ jsxs14("span", { className: "pt-number", children: [
  /* @__PURE__ */ jsx15(
    "input",
    {
      id: props.id,
      name: props.name ?? props.id,
      type: "number",
      "aria-label": props.label,
      min: props.step ? "0" : "1",
      step: props.step ?? "1",
      defaultValue: props.value
    }
  ),
  /* @__PURE__ */ jsx15("span", { className: "px-muted", children: props.unit })
] });
var numberIn = (form, name) => Number(form?.elements.namedItem(name)?.value);
var capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);
var RETENTION = /^retention\.(\w+)_days$/;
function Storage(props) {
  const { ctx } = props;
  const form = useRef5(null);
  const loader = useTabLoader(
    props,
    async () => {
      const [report, config] = await Promise.all([
        ctx.api.read("storage.report"),
        ctx.api.read("config.show", { key: "retention" })
      ]);
      return {
        rev: Math.max(report.rev, config.rev),
        result: { report: report.result, values: config.result.values }
      };
    },
    /^config\.changed$/
  );
  const saveThreshold = async () => {
    const value = numberIn(form.current, "threshold");
    if (!(value > 0)) return;
    const args = { key: "storage.warn_size_gb", value };
    const saved = await ctx.run("config.set", args);
    if (saved !== void 0) showToast6("Warning threshold saved.");
  };
  const saveRetention = async (kept) => {
    let saved = 0;
    for (const [key, was] of kept) {
      const value = numberIn(form.current, key);
      if (!(value >= 1) || value === was) continue;
      if (await ctx.run("config.set", { key, value }) === void 0) return;
      saved++;
    }
    if (saved > 0) showToast6("Retention saved.");
    await loader.refetch();
  };
  return /* @__PURE__ */ jsx15("section", { "aria-label": "Storage", children: /* @__PURE__ */ jsx15(Loaded, { loader, children: ({ report, values }) => {
    const parts = storageParts(report);
    const kept = Object.entries(values).filter(([key]) => RETENTION.test(key)).map(([key, v]) => [key, Number(v.value)]);
    return /* @__PURE__ */ jsxs14("form", { ref: form, onSubmit: (e) => e.preventDefault(), children: [
      /* @__PURE__ */ jsxs14(Panel, { title: "Data folder", children: [
        /* @__PURE__ */ jsxs14("p", { className: report.warn ? "px-warn-text" : void 0, children: [
          "Data folder ",
          sizeText(report.total),
          " of",
          " ",
          sizeText(report.threshold),
          " warning threshold"
        ] }),
        /* @__PURE__ */ jsx15("div", { className: "px-storage-bar", "aria-hidden": "true", children: parts.map((p) => /* @__PURE__ */ jsx15(
          "span",
          {
            className: `px-storage-${p.label}`,
            style: { width: `${(p.share * 100).toFixed(2)}%` }
          },
          p.label
        )) }),
        /* @__PURE__ */ jsx15("ul", { className: "px-storage-legend", children: parts.map((p) => /* @__PURE__ */ jsxs14("li", { children: [
          /* @__PURE__ */ jsx15("span", { className: `px-swatch px-storage-${p.label}` }),
          p.label,
          " ",
          p.text
        ] }, p.label)) }),
        /* @__PURE__ */ jsxs14(
          Setting,
          {
            id: "px-storage-threshold",
            label: "Warning threshold",
            help: "Plexus warns once the data folder is larger than this.",
            children: [
              /* @__PURE__ */ jsx15(
                NumberInput,
                {
                  id: "px-storage-threshold",
                  name: "threshold",
                  label: "Warning threshold (GB)",
                  value: report.threshold / 1e9,
                  step: "0.1",
                  unit: "GB"
                }
              ),
              /* @__PURE__ */ jsx15(Write, { onClick: saveThreshold, children: "Save threshold" })
            ]
          }
        )
      ] }),
      /* @__PURE__ */ jsx15(
        Panel,
        {
          title: "Retention",
          note: "How long old files are kept before Plexus deletes them.",
          tools: /* @__PURE__ */ jsx15(Write, { onClick: () => saveRetention(kept), children: "Save retention" }),
          children: kept.map(([key, days]) => {
            const name = RETENTION.exec(key)?.[1] ?? key;
            const id = `px-retention-${name}`;
            return /* @__PURE__ */ jsx15(Setting, { id, label: capital(name), children: /* @__PURE__ */ jsx15(
              NumberInput,
              {
                id,
                name: key,
                label: `${name} days`,
                value: days,
                unit: "days"
              }
            ) }, key);
          })
        }
      ),
      /* @__PURE__ */ jsx15(Panel, { title: "Reclaim git space", children: /* @__PURE__ */ jsxs14("p", { children: [
        "Run ",
        /* @__PURE__ */ jsx15("code", { children: "plexus compact --history" }),
        " in a terminal. It prints a link to the dashboard that shows a dry run first."
      ] }) })
    ] });
  } }) });
}
function Backup(props) {
  const { ctx } = props;
  const form = useRef5(null);
  const loader = useTabLoader(
    props,
    async () => {
      const key = "backup.warn_after_days";
      const [board, config] = await Promise.all([
        ctx.board(),
        ctx.api.read("config.show", { key })
      ]);
      return {
        rev: Math.max(board.rev, config.rev),
        result: {
          backup: board.result.backup,
          days: config.result.values[key]?.value ?? 7
        }
      };
    },
    /^config\.changed$/
  );
  const save = async () => {
    const value = numberIn(form.current, "days");
    if (!(value >= 1)) return;
    const args = { key: "backup.warn_after_days", value };
    const saved = await ctx.run("config.set", args);
    if (saved !== void 0) showToast6("Backup warning saved.");
  };
  return /* @__PURE__ */ jsx15("section", { "aria-label": "Backup", children: /* @__PURE__ */ jsx15(Loaded, { loader, children: ({ backup, days }) => /* @__PURE__ */ jsxs14("form", { ref: form, onSubmit: (e) => e.preventDefault(), children: [
    /* @__PURE__ */ jsx15(
      Panel,
      {
        title: backup?.last ? `Last backup ${timeText2(backup.last)}` : "No backup yet",
        note: backup?.last && !backup.warn ? "Covers the data and the config folders." : "A backup is due. It covers the data and the config folders.",
        tools: /* @__PURE__ */ jsx15(
          Write,
          {
            primary: true,
            onClick: () => openBackup(ctx, () => void loader.refetch()),
            children: "Back up now"
          }
        ),
        children: /* @__PURE__ */ jsxs14(
          Setting,
          {
            id: "px-backup-days",
            label: "Warn after",
            help: "Plexus reminds you when the last backup is older.",
            children: [
              /* @__PURE__ */ jsx15(
                NumberInput,
                {
                  id: "px-backup-days",
                  name: "days",
                  label: "Warn after (days)",
                  value: days,
                  unit: "days"
                }
              ),
              /* @__PURE__ */ jsx15(Write, { onClick: save, children: "Save" })
            ]
          }
        )
      }
    ),
    /* @__PURE__ */ jsx15(Panel, { title: "Restore", children: /* @__PURE__ */ jsxs14("p", { children: [
      "Restore is not offered here. To restore into empty data and config folders, run ",
      /* @__PURE__ */ jsx15("code", { children: "plexus restore <dir>" }),
      " in a terminal."
    ] }) })
  ] }) }) });
}
var MARK = { error: "Error", warn: "Warning", info: "Info" };
var FindingRow = ({ finding: f }) => /* @__PURE__ */ jsxs14(
  "li",
  {
    className: "pt-item pt-finding",
    "data-finding": f.severity === "info" ? void 0 : f.severity,
    "data-severity": f.severity,
    children: [
      /* @__PURE__ */ jsx15("b", { children: MARK[f.severity] }),
      /* @__PURE__ */ jsxs14("div", { children: [
        /* @__PURE__ */ jsx15("p", { children: f.message }),
        f.fix && /* @__PURE__ */ jsxs14("p", { className: "pt-fix", children: [
          "Fix: ",
          /* @__PURE__ */ jsx15("code", { children: f.fix }),
          " ",
          /* @__PURE__ */ jsx15(Copy, { text: f.fix })
        ] })
      ] })
    ]
  }
);
function Doctor(props) {
  const { ctx } = props;
  const [all, setAll] = useState12(false);
  const loader = useTabLoader(
    props,
    () => ctx.api.read("doctor.run")
  );
  const restart = async () => {
    const sure = await confirmDialog8({
      title: "Restart server?",
      content: ["The page reconnects when the server is back."],
      label: "Restart"
    });
    if (sure) void ctx.run("server.restart");
  };
  return /* @__PURE__ */ jsxs14("section", { "aria-label": "Doctor", children: [
    /* @__PURE__ */ jsx15(
      Panel,
      {
        title: "Checks",
        tools: /* @__PURE__ */ jsx15("button", { type: "button", onClick: () => void loader.refetch(), children: "Run now" }),
        children: /* @__PURE__ */ jsx15(Loaded, { loader, children: ({ findings }) => {
          const { shown, info } = sortFindings(findings);
          const list = (items) => /* @__PURE__ */ jsx15("ul", { className: "pt-list", children: items.map((f) => /* @__PURE__ */ jsx15(FindingRow, { finding: f }, `${f.check} ${f.message}`)) });
          return /* @__PURE__ */ jsxs14(Fragment10, { children: [
            shown.length > 0 ? list(shown) : /* @__PURE__ */ jsx15("p", { children: "No errors or warnings." }),
            info.length > 0 && /* @__PURE__ */ jsxs14("p", { className: "pt-more", children: [
              /* @__PURE__ */ jsx15("span", { className: "px-muted", children: plural(info.length, "info finding") }),
              " ",
              /* @__PURE__ */ jsx15(
                "button",
                {
                  type: "button",
                  "aria-expanded": all,
                  onClick: () => setAll(!all),
                  children: all ? "Hide" : "Show all"
                }
              )
            ] }),
            all && list(info)
          ] });
        } })
      }
    ),
    /* @__PURE__ */ jsx15(
      Panel,
      {
        title: "Server",
        tools: /* @__PURE__ */ jsxs14(Fragment10, { children: [
          /* @__PURE__ */ jsx15("a", { className: "px-button", href: "#/setup", children: "Setup checklist" }),
          /* @__PURE__ */ jsx15(Write, { onClick: restart, children: "Restart server" })
        ] })
      }
    )
  ] });
}

// src/settings/settings.tsx
import { jsx as jsx16, jsxs as jsxs15 } from "./react.js";
var GROUPS = [
  {
    title: "Agents",
    tabs: [
      { id: "policy", title: "Send policy", icon: "send", Body: Policy },
      { id: "host", title: "Agent host", icon: "session", Body: Host }
    ]
  },
  {
    title: "Connections",
    tabs: [
      {
        id: "plugins",
        title: "Plugins and packages",
        icon: "plug",
        Body: Plugins
      },
      {
        id: "credentials",
        title: "Credentials",
        icon: "key",
        Body: Credentials
      }
    ]
  },
  {
    title: "Dashboard",
    tabs: [
      {
        id: "appearance",
        title: "Appearance",
        icon: "palette",
        Body: Appearance
      },
      { id: "board", title: "Board", icon: "columns", Body: Board }
    ]
  },
  {
    title: "Configuration",
    tabs: [
      { id: "files", title: "Config files", icon: "page", Body: Files },
      {
        id: "proposals",
        title: "Config proposals",
        icon: "edit",
        Body: Proposals
      }
    ]
  },
  {
    title: "Upkeep",
    tabs: [
      { id: "storage", title: "Storage", icon: "disk", Body: Storage },
      { id: "backup", title: "Backup", icon: "save", Body: Backup },
      { id: "doctor", title: "Doctor", icon: "pulse", Body: Doctor }
    ]
  }
];
function Settings(props) {
  const { current, ...rest } = props;
  const tab = GROUPS.flatMap((g) => g.tabs).find((t) => t.id === current);
  if (!tab) return null;
  return /* @__PURE__ */ jsxs15("section", { className: "pt", "aria-label": "Settings", children: [
    /* @__PURE__ */ jsx16("nav", { className: "pt-nav", "aria-label": "Settings", children: GROUPS.map((g) => /* @__PURE__ */ jsxs15("div", { children: [
      /* @__PURE__ */ jsx16("h2", { children: g.title }),
      /* @__PURE__ */ jsx16("ul", { children: g.tabs.map((t) => /* @__PURE__ */ jsx16("li", { children: /* @__PURE__ */ jsxs15(
        "a",
        {
          href: `#/settings/${t.id}`,
          "aria-current": t === tab ? "page" : void 0,
          children: [
            /* @__PURE__ */ jsx16(Icon, { name: t.icon, size: 18 }),
            t.title
          ]
        }
      ) }, t.id)) })
    ] }, g.title)) }),
    /* @__PURE__ */ jsxs15("div", { className: "pt-main", children: [
      /* @__PURE__ */ jsx16(
        "select",
        {
          className: "pt-pick",
          "aria-label": "Settings tab",
          value: current,
          onChange: (e) => {
            location.hash = `#/settings/${e.target.value}`;
          },
          children: GROUPS.map((g) => /* @__PURE__ */ jsx16("optgroup", { label: g.title, children: g.tabs.map((t) => /* @__PURE__ */ jsx16("option", { value: t.id, children: t.title }, t.id)) }, g.title))
        }
      ),
      /* @__PURE__ */ jsx16("h1", { children: tab.title }),
      /* @__PURE__ */ jsx16(tab.Body, { ...rest })
    ] })
  ] });
}
function mount(el, current, query, ctx) {
  const watching = /* @__PURE__ */ new Set();
  const watch = (fn, types) => {
    const entry = { fn, types };
    watching.add(entry);
    return () => watching.delete(entry);
  };
  const root = createRoot2(el);
  root.render(
    /* @__PURE__ */ jsx16(Settings, { current, query, ctx, watch })
  );
  return {
    refetch() {
      for (const { fn } of watching) fn();
    },
    events(events) {
      for (const { fn, types } of watching) {
        if (types && events.some((e) => types.test(e.type))) fn();
      }
    },
    unmount: () => root.unmount()
  };
}
export {
  mount
};
