// src/approvals.tsx
import { useCallback, useEffect as useEffect5, useRef as useRef2, useState as useState6 } from "./react.js";
import { createRoot } from "./react.js";
import { ApiError as ApiError2 } from "/assets/api.js";
import { timeText } from "/assets/time.js";

// src/action-detail.tsx
import { useEffect as useEffect4, useState as useState4 } from "./react.js";
import {
  currentMode,
  exactText,
  LONG_CONTENT,
  modeText,
  shortHash,
  targetRows,
  verifyAction
} from "/assets/approval-data.js";
import { clockText } from "/assets/time.js";

// src/bar.tsx
import { useEffect as useEffect2, useId as useId2, useState as useState2 } from "./react.js";

// src/parts.tsx
import { useEffect, useId, useRef, useState } from "./react.js";
import { ApiError } from "/assets/api.js";
import { renderMarkdown } from "/assets/chat/markdown.js";
import { errorText } from "/assets/errors.js";
import { Fragment, jsx, jsxs } from "./react.js";
function useOffline() {
  const isOffline = () => document.documentElement.hasAttribute("data-px-offline");
  const [offline, setOffline] = useState(isOffline);
  useEffect(() => {
    const root = document.documentElement;
    const read = () => setOffline(root.hasAttribute("data-px-offline"));
    const observer = new MutationObserver(read);
    observer.observe(root, { attributeFilter: ["data-px-offline"] });
    read();
    return () => observer.disconnect();
  }, []);
  return offline;
}
function Markdown({ text }) {
  const ref = useRef(null);
  useEffect(() => {
    ref.current?.replaceChildren(renderMarkdown(text));
  }, [text]);
  return /* @__PURE__ */ jsx("div", { ref });
}
function SafeLink({ url, text }) {
  const address = String(url ?? "");
  return /^https?:\/\//i.test(address) ? /* @__PURE__ */ jsx("a", { href: address, target: "_blank", rel: "noopener noreferrer", children: text ?? address }) : /* @__PURE__ */ jsx("span", { children: text ?? address });
}
function Warning({ children }) {
  return /* @__PURE__ */ jsxs("div", { className: "pa-warning", children: [
    /* @__PURE__ */ jsx("svg", { viewBox: "0 0 24 24", width: "18", height: "18", "aria-hidden": "true", children: /* @__PURE__ */ jsx(
      "path",
      {
        d: "M12 4 2.8 20h18.4zM12 10v4.5M12 17.2v.3",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: "1.8",
        strokeLinecap: "round",
        strokeLinejoin: "round"
      }
    ) }),
    /* @__PURE__ */ jsx("div", { children })
  ] });
}
function failure(err) {
  if (!(err instanceof ApiError)) return String(err);
  const errors = err.details?.errors;
  return errors?.length ? errors.map((e) => e.message).join(" ") : errorText(err, { retryAfter: err.retryAfter });
}
var isConflict = (err) => err instanceof ApiError && err.code === "conflict";
function useChanged(version, onChange) {
  const seen = useRef(version);
  const own = useRef(false);
  const notify = useRef(onChange);
  notify.current = onChange;
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    if (!own.current) notify.current();
    own.current = false;
  }, [version]);
  return () => {
    own.current = true;
  };
}
function Field(props) {
  const id = useId();
  const common = {
    id,
    value: props.value,
    className: props.mono ? "pa-mono" : void 0,
    spellCheck: !props.mono
  };
  return /* @__PURE__ */ jsxs(Fragment, { children: [
    /* @__PURE__ */ jsx("label", { htmlFor: id, children: props.label }),
    props.rows ? /* @__PURE__ */ jsx(
      "textarea",
      {
        ...common,
        rows: props.rows,
        onChange: (e) => props.onChange(e.target.value)
      }
    ) : /* @__PURE__ */ jsx(
      "input",
      {
        ...common,
        type: "text",
        onChange: (e) => props.onChange(e.target.value)
      }
    )
  ] });
}

// src/bar.tsx
import { jsx as jsx2, jsxs as jsxs2 } from "./react.js";
var SETTLE_MS = 600;
function Bar(props) {
  const offline = useOffline();
  const [busy, setBusy] = useState2(false);
  const [note, setNote] = useState2(null);
  const [error, setError] = useState2("");
  const [settled, setSettled] = useState2("");
  const id = useId2();
  useEffect2(() => {
    const timer = setTimeout(() => setSettled(props.version), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [props.version]);
  const title = offline ? "Plexus server is not reachable" : void 0;
  async function once(work) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }
  function sendBack() {
    const text = (note ?? "").trim();
    if (!text) {
      setError("Write a short note so the agent knows what to change.");
      return;
    }
    void once(() => props.onReject(text));
  }
  if (props.editing) {
    return /* @__PURE__ */ jsxs2("div", { className: "pa-bar", "data-actions": "", children: [
      /* @__PURE__ */ jsx2(
        "button",
        {
          type: "button",
          className: "pa-primary",
          disabled: busy || offline,
          title,
          onClick: () => void once(props.onSave),
          children: props.saveLabel
        }
      ),
      /* @__PURE__ */ jsx2("button", { type: "button", onClick: props.onCancelEdit, children: "Cancel" })
    ] });
  }
  if (note !== null) {
    return /* @__PURE__ */ jsxs2("div", { className: "pa-bar pa-bar-note", "data-actions": "", children: [
      /* @__PURE__ */ jsx2("label", { htmlFor: id, children: "What should change?" }),
      /* @__PURE__ */ jsx2(
        "textarea",
        {
          id,
          rows: 2,
          autoFocus: true,
          value: note,
          "aria-describedby": `${id}-error`,
          onChange: (e) => {
            setNote(e.target.value);
            setError("");
          }
        }
      ),
      /* @__PURE__ */ jsx2("p", { id: `${id}-error`, className: "pa-error", "aria-live": "polite", children: error }),
      /* @__PURE__ */ jsxs2("div", { className: "pa-buttons", children: [
        /* @__PURE__ */ jsx2(
          "button",
          {
            type: "button",
            className: "pa-primary",
            disabled: busy || offline,
            title,
            onClick: sendBack,
            children: "Send back"
          }
        ),
        /* @__PURE__ */ jsx2("button", { type: "button", onClick: () => setNote(null), children: "Cancel" })
      ] })
    ] });
  }
  return /* @__PURE__ */ jsxs2("div", { className: "pa-bar", "data-actions": "", children: [
    /* @__PURE__ */ jsx2(
      "button",
      {
        type: "button",
        className: "pa-primary",
        disabled: busy || offline || !props.ready || settled !== props.version,
        title,
        onClick: () => void once(props.onApprove),
        children: props.approve
      }
    ),
    props.onEdit && /* @__PURE__ */ jsx2(
      "button",
      {
        type: "button",
        disabled: busy || offline,
        title,
        onClick: props.onEdit,
        children: "Edit"
      }
    ),
    /* @__PURE__ */ jsx2(
      "button",
      {
        type: "button",
        disabled: busy || offline,
        title,
        onClick: () => {
          setNote("");
          setError("");
        },
        children: "Reject\u2026"
      }
    )
  ] });
}

// src/frame.tsx
import { useEffect as useEffect3, useState as useState3 } from "./react.js";
import { Fragment as Fragment2, jsx as jsx3, jsxs as jsxs3 } from "./react.js";
function Why(props) {
  const { job, ctx, children } = props;
  const [title, setTitle] = useState3(null);
  useEffect3(() => {
    let live = true;
    setTitle(null);
    if (job) {
      ctx.api.read("job.show", { id: job }).then((r) => live && setTitle(r.result.title ?? null)).catch(() => {
      });
    }
    return () => {
      live = false;
    };
  }, [job, ctx]);
  return /* @__PURE__ */ jsxs3("p", { className: "pa-why", children: [
    job ? /* @__PURE__ */ jsxs3(Fragment2, { children: [
      "Asked for ",
      /* @__PURE__ */ jsx3("a", { href: `#/card/job:${job}`, children: title ?? job }),
      ":",
      " "
    ] }) : "The agent says: ",
    "\u201C",
    children,
    "\u201D"
  ] });
}

// src/action-detail.tsx
import { Fragment as Fragment3, jsx as jsx4, jsxs as jsxs4 } from "./react.js";
var NAMES = {
  github: "GitHub",
  jira: "Jira",
  confluence: "Confluence",
  slack: "Slack"
};
var outletName = (id) => NAMES[id] ?? id;
var isFields = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function actionTitle(a) {
  return a.preview?.title || a.preview?.target_label || `${outletName(a.integration)} ${a.action}`;
}
var CHANGED = "The content changed after you opened it. Review it again.";
function ActionDetail({
  item: a,
  ctx,
  onDone,
  onReload
}) {
  const [check, setCheck] = useState4(null);
  const [extra, setExtra] = useState4({ mode: null, schema: null });
  const [all, setAll] = useState4(false);
  const [message, setMessage] = useState4("");
  const [draft, setDraft] = useState4(null);
  useEffect4(() => {
    let live = true;
    setCheck(null);
    setAll(false);
    verifyAction(a).catch(() => ({ ok: false, hash: "" })).then((c) => live && setCheck(c));
    void Promise.all([
      ctx.api.read("policy.show", { outlet: a.integration }).then(
        (r) => currentMode(
          r.result.outlets.find(
            (o) => o.outlet === a.integration
          ),
          a.action
        )
      ).catch(() => null),
      ctx.api.read("outbox.catalog", { integration: a.integration }).then(
        (r) => r.result.actions.find(
          (x) => x.action === a.action
        )?.target_schema ?? null
      ).catch(() => null)
    ]).then(([mode, schema]) => live && setExtra({ mode, schema }));
    return () => {
      live = false;
    };
  }, [a, ctx]);
  const ownChange = useChanged(a.content_sha256, () => setMessage(CHANGED));
  const text = exactText(a.content);
  const partial = text.length > LONG_CONTENT && !all;
  const title = actionTitle(a);
  const sendsAtOnce = extra.mode === "auto";
  async function approve() {
    setMessage("");
    try {
      await ctx.api.write("outbox.approve", {
        id: a.id,
        content_sha256: check?.hash
      });
      onDone("Sent.");
    } catch (err) {
      if (isConflict(err)) {
        await onReload();
        setMessage(CHANGED);
      } else setMessage(failure(err));
    }
  }
  async function reject(note) {
    try {
      await ctx.api.write("outbox.reject", { id: a.id, note });
      onDone("Sent back with your note.");
    } catch (err) {
      setMessage(failure(err));
    }
  }
  async function save() {
    if (!draft) return;
    setMessage("");
    let next;
    try {
      next = fromDraft(a, draft);
    } catch (err) {
      setMessage(`Could not save: ${err.message}`);
      return;
    }
    try {
      await ctx.api.write("outbox.edit", {
        id: a.id,
        ...next,
        expect_rev: draft.rev
      });
      ownChange();
      setDraft(null);
      try {
        await ctx.api.write("outbox.submit", { id: a.id });
      } catch (err) {
        onDone(
          `Saved as a draft, but not submitted: ${failure(err)} It is in the outbox history.`
        );
        return;
      }
      if (sendsAtOnce) onDone("Saved and sent.");
      else await onReload();
    } catch (err) {
      setMessage(
        isConflict(err) ? "This changed while you were editing. Copy your text, then cancel and open it again." : failure(err)
      );
    }
  }
  return /* @__PURE__ */ jsxs4(Fragment3, { children: [
    /* @__PURE__ */ jsxs4("div", { className: "pa-body", "data-approval": a.id, "data-action-state": a.state, children: [
      /* @__PURE__ */ jsx4("h1", { children: title }),
      a.preview?.target_label && a.preview.target_label !== title && /* @__PURE__ */ jsx4("p", { className: "pa-where", "data-preview-label": "", children: /* @__PURE__ */ jsx4(SafeLink, { url: a.preview.url, text: a.preview.target_label }) }),
      /* @__PURE__ */ jsx4(Why, { job: a.job, ctx, children: a.summary }),
      message && /* @__PURE__ */ jsx4("p", { className: "pa-error", role: "alert", "data-approval-message": "", children: message }),
      check && !check.ok && /* @__PURE__ */ jsx4(Warning, { children: "The content could not be verified, so it cannot be sent. Reload the page." }),
      (a.preview?.warnings ?? []).map((w) => /* @__PURE__ */ jsx4(Warning, { children: w }, w)),
      draft ? /* @__PURE__ */ jsx4(Editor, { draft, onChange: setDraft }) : /* @__PURE__ */ jsxs4(Fragment3, { children: [
        (a.preview?.lines ?? []).length > 0 && /* @__PURE__ */ jsx4("ul", { className: "pa-lines", "data-preview-lines": "", children: a.preview?.lines?.map((l) => /* @__PURE__ */ jsx4("li", { children: l }, l)) }),
        /* @__PURE__ */ jsx4("div", { className: "pa-content", "data-rendered": "", children: /* @__PURE__ */ jsx4(Content, { action: a, partial, text }) }),
        partial && /* @__PURE__ */ jsxs4("button", { type: "button", onClick: () => setAll(true), children: [
          "Load all ",
          text.length,
          " characters"
        ] })
      ] }),
      /* @__PURE__ */ jsxs4("details", { className: "pa-details", children: [
        /* @__PURE__ */ jsx4("summary", { children: "Details" }),
        /* @__PURE__ */ jsxs4("dl", { children: [
          targetRows(a.target, extra.schema).map(([k, v]) => /* @__PURE__ */ jsxs4("div", { "data-target-field": k, children: [
            /* @__PURE__ */ jsx4("dt", { children: k }),
            /* @__PURE__ */ jsx4("dd", { "data-target-value": "", children: k === "url" ? /* @__PURE__ */ jsx4(SafeLink, { url: v }) : v })
          ] }, k)),
          /* @__PURE__ */ jsxs4("div", { children: [
            /* @__PURE__ */ jsx4("dt", { children: "Policy" }),
            /* @__PURE__ */ jsxs4("dd", { "data-policy": "", children: [
              outletName(a.integration),
              " ",
              a.action,
              ":",
              " ",
              modeText(a.policy === "auto" ? "auto" : "ask"),
              a.chat_approval && "; the orchestrator may also approve it from your words in chat"
            ] })
          ] }),
          (a.auto_skipped ?? []).map((r) => /* @__PURE__ */ jsxs4("div", { children: [
            /* @__PURE__ */ jsx4("dt", { children: "Not automatic" }),
            /* @__PURE__ */ jsxs4("dd", { children: [
              "Rule ",
              r.rule ?? "(unnamed)",
              ": ",
              r.reason
            ] })
          ] }, `${r.rule}${r.reason}`)),
          /* @__PURE__ */ jsxs4("div", { children: [
            /* @__PURE__ */ jsx4("dt", { children: "Drafted" }),
            /* @__PURE__ */ jsx4("dd", { children: clockText(a.created) })
          ] }),
          /* @__PURE__ */ jsxs4("div", { children: [
            /* @__PURE__ */ jsx4("dt", { children: "SHA-256" }),
            /* @__PURE__ */ jsxs4("dd", { children: [
              /* @__PURE__ */ jsx4("code", { "data-hash": "", title: a.content_sha256, children: shortHash(a.content_sha256) }),
              " ",
              /* @__PURE__ */ jsx4("span", { "data-hash-status": "", children: check?.ok ? "matches the content shown" : "not verified" })
            ] })
          ] })
        ] }),
        /* @__PURE__ */ jsx4("h2", { children: "Exact content" }),
        /* @__PURE__ */ jsx4("pre", { className: "pa-exact", "data-exact": "", children: partial ? text.slice(0, LONG_CONTENT) : text })
      ] })
    ] }),
    /* @__PURE__ */ jsx4(
      Bar,
      {
        approve: "Approve and send",
        version: a.content_sha256,
        ready: check?.ok === true && !partial,
        editing: draft !== null,
        saveLabel: sendsAtOnce ? "Save and send" : "Save",
        onEdit: () => {
          setMessage("");
          setDraft(toDraft(a));
        },
        onApprove: approve,
        onReject: reject,
        onSave: save,
        onCancelEdit: () => {
          setMessage("");
          setDraft(null);
        }
      }
    )
  ] });
}
function Content(props) {
  const { action: a, partial, text } = props;
  if (partial) return /* @__PURE__ */ jsx4(Markdown, { text: text.slice(0, LONG_CONTENT) });
  if (typeof a.preview?.text === "string") {
    return /* @__PURE__ */ jsx4(Markdown, { text: a.preview.text });
  }
  if (typeof a.content === "string") return /* @__PURE__ */ jsx4(Markdown, { text: a.content });
  if (!isFields(a.content)) return /* @__PURE__ */ jsx4("pre", { children: text });
  return /* @__PURE__ */ jsx4("dl", { children: Object.entries(a.content).map(([k, v]) => /* @__PURE__ */ jsxs4("div", { children: [
    /* @__PURE__ */ jsx4("dt", { children: k }),
    /* @__PURE__ */ jsx4("dd", { children: typeof v === "string" ? /* @__PURE__ */ jsx4(Markdown, { text: v }) : /* @__PURE__ */ jsx4("pre", { children: JSON.stringify(v, null, 2) }) })
  ] }, k)) });
}
var field = (key, label, v) => ({
  key,
  label,
  text: typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "",
  json: typeof v !== "string"
});
function toDraft(a) {
  const all = (v) => Object.entries(v).map(([k, value]) => field(k, k, value));
  return {
    rev: a.rev,
    content: isFields(a.content) ? all(a.content) : [field("", "Text", a.content)],
    target: all(a.target)
  };
}
function fromDraft(a, d) {
  const value = (f) => f.json ? JSON.parse(f.text) : f.text;
  const all = (fields) => Object.fromEntries(fields.map((f) => [f.key, value(f)]));
  return {
    content: isFields(a.content) ? all(d.content) : value(d.content[0]),
    target: all(d.target)
  };
}
function Editor(props) {
  const { draft, onChange } = props;
  const set = (part, key, text) => onChange({
    ...draft,
    [part]: draft[part].map((f) => f.key === key ? { ...f, text } : f)
  });
  return /* @__PURE__ */ jsxs4("div", { className: "pa-editor", children: [
    draft.content.map((f) => /* @__PURE__ */ jsx4(
      Field,
      {
        label: f.label,
        rows: f.text.length > 200 || f.key === "" ? 10 : 2,
        value: f.text,
        onChange: (text) => set("content", f.key, text)
      },
      f.key
    )),
    /* @__PURE__ */ jsxs4("details", { children: [
      /* @__PURE__ */ jsx4("summary", { children: "Change where it goes" }),
      draft.target.map((f) => /* @__PURE__ */ jsx4(
        Field,
        {
          label: f.label,
          value: f.text,
          onChange: (text) => set("target", f.key, text)
        },
        f.key
      ))
    ] })
  ] });
}

// src/proposal-detail.tsx
import { useState as useState5 } from "./react.js";
import { shortHash as shortHash2 } from "/assets/approval-data.js";
import {
  diffRows,
  fileKind,
  isMarkdown,
  orderFiles
} from "/assets/proposals-data.js";
import { clockText as clockText2 } from "/assets/time.js";
import { Fragment as Fragment4, jsx as jsx5, jsxs as jsxs5 } from "./react.js";
function proposalTitle(p) {
  const effects = p.effects ?? [];
  if (effects.length === 1) return effects[0].text;
  return effects.length === 0 ? "Change the layout or comments of your configuration" : `Change your configuration: ${effects.length} effects`;
}
var CHANGED2 = "The proposal changed after you opened it. Review it again.";
function ProposalDetail({
  item: p,
  ctx,
  onDone,
  onReload
}) {
  const [message, setMessage] = useState5("");
  const [drafts, setDrafts] = useState5(null);
  const ownChange = useChanged(p.sha256, () => setMessage(CHANGED2));
  const effects = p.effects ?? [];
  const files = orderFiles(p.files);
  const editable = files.filter((f) => f.text !== void 0);
  const plain = effects.filter((e) => !e.loosens);
  async function apply() {
    setMessage("");
    try {
      const { result } = await ctx.api.write("config.applyProposal", {
        id: p.id,
        confirm: p.sha256
      });
      const restart = result.restart ?? [];
      onDone(
        restart.length ? `Applied. Restart Plexus to use the new ${restart.join(", ")}.` : "Applied."
      );
    } catch (err) {
      const paths = isConflict(err) ? err.details.paths : void 0;
      if (paths?.length) {
        setMessage(
          `${paths.join(", ")} changed since this was proposed. Reject it, so the agent proposes it again.`
        );
      } else if (isConflict(err)) {
        await onReload();
        setMessage(CHANGED2);
      } else setMessage(failure(err));
    }
  }
  async function reject(note) {
    try {
      await ctx.api.write("config.rejectProposal", { id: p.id, note });
      onDone("Sent back with your note.");
    } catch (err) {
      setMessage(failure(err));
    }
  }
  async function save() {
    if (!drafts) return;
    setMessage("");
    let confirm = drafts.sha256;
    try {
      for (const f of editable) {
        const text = drafts.texts[f.path];
        if (text === void 0 || text === f.text) continue;
        const { result } = await ctx.api.write("config.editProposal", {
          id: p.id,
          confirm,
          path: f.path,
          text
        });
        confirm = result.sha256;
        ownChange();
      }
      setDrafts(null);
      await onReload();
    } catch (err) {
      setMessage(failure(err));
      if (confirm !== drafts.sha256) {
        setDrafts({ ...drafts, sha256: confirm });
        await onReload();
      }
    }
  }
  return /* @__PURE__ */ jsxs5(Fragment4, { children: [
    /* @__PURE__ */ jsxs5("div", { className: "pa-body", "data-proposal": p.id, children: [
      /* @__PURE__ */ jsx5("h1", { children: proposalTitle(p) }),
      /* @__PURE__ */ jsx5(Why, { job: p.job, ctx, children: p.reason }),
      message && /* @__PURE__ */ jsx5("p", { className: "pa-error", role: "alert", children: message }),
      effects.filter((e) => e.loosens).map((e) => /* @__PURE__ */ jsxs5(Warning, { children: [
        /* @__PURE__ */ jsx5("strong", { children: "Less safe:" }),
        " ",
        e.text
      ] }, e.text)),
      effects.length > 1 && plain.length > 0 && /* @__PURE__ */ jsx5("ul", { className: "pa-lines", children: plain.map((e) => /* @__PURE__ */ jsx5("li", { children: e.text }, e.text)) }),
      p.restart && /* @__PURE__ */ jsx5("p", { className: "pa-muted", "data-restart": "", children: p.restart.length > 0 ? `Needs a restart for ${p.restart.join(", ")}.` : "In effect at once. No restart needed." }),
      drafts ? editable.map((f) => /* @__PURE__ */ jsx5("div", { className: "pa-editor", children: /* @__PURE__ */ jsx5(
        Field,
        {
          label: fileKind(f.path),
          rows: 18,
          mono: true,
          value: drafts.texts[f.path] ?? f.text ?? "",
          onChange: (text) => setDrafts({
            ...drafts,
            texts: { ...drafts.texts, [f.path]: text }
          })
        }
      ) }, f.path)) : files.map((f) => /* @__PURE__ */ jsx5(
        File,
        {
          file: f,
          open: files.length === 1 && (effects.length === 0 || !/\.yaml$/.test(f.path))
        },
        f.path
      )),
      /* @__PURE__ */ jsxs5("details", { className: "pa-details", children: [
        /* @__PURE__ */ jsx5("summary", { children: "Details" }),
        /* @__PURE__ */ jsxs5("dl", { children: [
          /* @__PURE__ */ jsxs5("div", { children: [
            /* @__PURE__ */ jsx5("dt", { children: "Policy" }),
            /* @__PURE__ */ jsx5("dd", { children: p.tier === "protected" ? "Always needs your approval" : "Needs your approval" })
          ] }),
          /* @__PURE__ */ jsxs5("div", { children: [
            /* @__PURE__ */ jsx5("dt", { children: "Proposed" }),
            /* @__PURE__ */ jsxs5("dd", { children: [
              clockText2(p.created),
              " as ",
              /* @__PURE__ */ jsx5("code", { children: p.name })
            ] })
          ] }),
          /* @__PURE__ */ jsxs5("div", { children: [
            /* @__PURE__ */ jsx5("dt", { children: "SHA-256" }),
            /* @__PURE__ */ jsx5("dd", { children: /* @__PURE__ */ jsx5("code", { title: p.sha256, children: shortHash2(p.sha256) }) })
          ] })
        ] })
      ] })
    ] }),
    /* @__PURE__ */ jsx5(
      Bar,
      {
        approve: "Approve this change",
        version: p.sha256,
        ready: true,
        editing: drafts !== null,
        saveLabel: "Save",
        onEdit: editable.length > 0 ? () => {
          setMessage("");
          setDrafts({ sha256: p.sha256, texts: {} });
        } : void 0,
        onApprove: apply,
        onReject: reject,
        onSave: save,
        onCancelEdit: () => {
          setMessage("");
          setDrafts(null);
        }
      }
    )
  ] });
}
var CHANGE = { add: "New", modify: "Changed", delete: "Deleted" };
function File({ file: f, open }) {
  const asText = f.change === "add" && isMarkdown(f.path) && f.text;
  return /* @__PURE__ */ jsxs5("details", { className: "pa-file", "data-file": f.path, open, children: [
    /* @__PURE__ */ jsxs5("summary", { children: [
      CHANGE[f.change],
      ": ",
      fileKind(f.path)
    ] }),
    asText ? /* @__PURE__ */ jsx5("div", { className: "pa-content", children: /* @__PURE__ */ jsx5(Markdown, { text: asText.replace(/^---\n[\s\S]*?\n---\n/, "") }) }) : /* @__PURE__ */ jsx5(Diff, { text: f.diff })
  ] });
}
function Diff({ text }) {
  return /* @__PURE__ */ jsx5("div", { className: "pa-diff", "data-diff": "", children: diffRows(text).map(
    (r, i) => r.kind === "hunk" ? i > 0 && // biome-ignore lint/suspicious/noArrayIndexKey: rows never move
    /* @__PURE__ */ jsx5("div", { className: "pa-diff-gap", children: "\u2026" }, i) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: rows never move
      /* @__PURE__ */ jsxs5("div", { className: `pa-diff-${r.kind}`, children: [
        /* @__PURE__ */ jsx5("span", { className: "pa-diff-mark", children: r.marker }),
        /* @__PURE__ */ jsx5("span", { children: r.text })
      ] }, i)
    )
  ) });
}

// src/approvals.tsx
import { jsx as jsx6, jsxs as jsxs6 } from "./react.js";
var asAction = (value) => ({
  kind: "action",
  key: `action:${value.id}`,
  created: value.created,
  value
});
var asProposal = (value) => ({
  kind: "proposal",
  key: `proposal:${value.id}`,
  created: value.created,
  value
});
async function readQueue(ctx) {
  const [actions, proposals] = await Promise.all([
    ctx.api.read("outbox.list", { state: ["submitted"], limit: 200 }),
    ctx.api.read("config.listProposals", { limit: 200 })
  ]);
  return [
    ...actions.result.items.map(asAction),
    ...proposals.result.items.map(asProposal)
  ].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
}
async function readItem(ctx, key) {
  const id = key.slice(key.indexOf(":") + 1);
  try {
    if (key.startsWith("action:")) {
      const a = (await ctx.api.read("outbox.show", { id })).result;
      return a.state === "submitted" ? asAction(a) : null;
    }
    const reply = await ctx.api.read("config.listProposals", { id });
    const p = reply.result.items[0];
    return p ? asProposal(p) : null;
  } catch (err) {
    if (err instanceof ApiError2 && err.code === "not_found") return null;
    throw err;
  }
}
function Approvals(props) {
  const { ctx, initial, handle } = props;
  const [queue, setQueue] = useState6(null);
  const [selected, setSelected] = useState6(initial);
  const [item, setItem] = useState6();
  const [message, setMessage] = useState6("");
  const [error, setError] = useState6("");
  const order = useRef2([]);
  const wanted = useRef2(selected);
  wanted.current = selected;
  const loadQueue = useCallback(async () => {
    try {
      const items = await readQueue(ctx);
      order.current = items.map((i) => i.key);
      setQueue(items);
      setError("");
      return items;
    } catch (err) {
      setError(failure(err));
      return null;
    }
  }, [ctx]);
  const loadItem = useCallback(
    async (key) => {
      try {
        const next = await readItem(ctx, key);
        if (wanted.current !== key) return;
        if (next && next.key !== key) {
          wanted.current = next.key;
          setSelected(next.key);
          ctx.replaceHash(`#/approvals/${next.key}`);
        }
        setItem(
          (old) => old && JSON.stringify(old) === JSON.stringify(next) ? old : next
        );
      } catch (err) {
        if (wanted.current === key) setError(failure(err));
      }
    },
    [ctx]
  );
  const select = useCallback(
    (key) => {
      wanted.current = key;
      setSelected(key);
      setItem(void 0);
      ctx.replaceHash(key ? `#/approvals/${key}` : "#/approvals");
    },
    [ctx]
  );
  useEffect5(() => {
    void loadQueue().then((items) => {
      if (items?.length && !wanted.current) select(items[0].key);
    });
  }, [loadQueue, select]);
  useEffect5(() => {
    if (selected) void loadItem(selected);
  }, [selected, loadItem]);
  useEffect5(() => {
    handle.refetch = () => {
      void loadQueue().then((items) => {
        if (items?.length && !wanted.current) select(items[0].key);
      });
      if (wanted.current) void loadItem(wanted.current);
    };
  }, [handle, loadQueue, loadItem, select]);
  async function done(text) {
    setMessage(text);
    const at = order.current.indexOf(selected);
    const rest = order.current.filter((k) => k !== selected);
    select(rest[Math.min(Math.max(at, 0), rest.length - 1)] ?? "");
    await loadQueue();
  }
  const reload = () => loadItem(selected);
  const count = queue?.length ?? 0;
  return /* @__PURE__ */ jsxs6("div", { className: "pa", "data-approvals": "", children: [
    /* @__PURE__ */ jsxs6("nav", { className: "pa-queue", "aria-label": "Waiting for you", children: [
      /* @__PURE__ */ jsx6("h2", { children: queue === null ? "Loading\u2026" : `${count} waiting` }),
      /* @__PURE__ */ jsx6("ul", { children: (queue ?? []).map((i) => /* @__PURE__ */ jsx6("li", { children: /* @__PURE__ */ jsxs6(
        "button",
        {
          type: "button",
          "aria-current": i.key === selected ? "true" : void 0,
          onClick: () => {
            setMessage("");
            if (i.key !== selected) select(i.key);
          },
          children: [
            /* @__PURE__ */ jsx6("span", { className: "pa-queue-title", children: i.kind === "action" ? actionTitle(i.value) : proposalTitle(i.value) }),
            /* @__PURE__ */ jsxs6("span", { className: "pa-muted", children: [
              i.kind === "action" ? outletName(i.value.integration) : "Configuration",
              " ",
              "\xB7 ",
              timeText(i.created)
            ] })
          ]
        }
      ) }, i.key)) })
    ] }),
    /* @__PURE__ */ jsxs6("section", { className: "pa-main", "aria-label": "Approval", children: [
      /* @__PURE__ */ jsx6("p", { className: "pa-status", role: "status", children: message }),
      error && /* @__PURE__ */ jsx6("p", { className: "pa-error", role: "alert", children: error }),
      !selected && queue !== null && /* @__PURE__ */ jsxs6("div", { className: "pa-body", children: [
        /* @__PURE__ */ jsx6("h1", { children: "Nothing is waiting for you" }),
        /* @__PURE__ */ jsxs6("p", { className: "pa-muted", children: [
          "New approvals appear here. ",
          /* @__PURE__ */ jsx6("a", { href: "#/outbox", children: "Outbox history" })
        ] })
      ] }),
      selected && item === null && /* @__PURE__ */ jsxs6("div", { className: "pa-body", "data-decided": "", children: [
        /* @__PURE__ */ jsx6("h1", { children: "This is no longer waiting for you" }),
        /* @__PURE__ */ jsxs6("p", { children: [
          "It was decided or withdrawn.",
          " ",
          /* @__PURE__ */ jsx6("a", { href: `#/${selected.replace(":", "/")}`, children: "Open its record" })
        ] })
      ] }),
      item?.kind === "action" && /* @__PURE__ */ jsx6(
        ActionDetail,
        {
          item: item.value,
          ctx,
          onDone: (text) => void done(text),
          onReload: reload
        },
        item.key
      ),
      item?.kind === "proposal" && /* @__PURE__ */ jsx6(
        ProposalDetail,
        {
          item: item.value,
          ctx,
          onDone: (text) => void done(text),
          onReload: reload
        },
        item.key
      )
    ] })
  ] });
}
function mount(el, param, ctx) {
  const handle = { refetch: () => {
  } };
  const root = createRoot(el);
  root.render(/* @__PURE__ */ jsx6(Approvals, { ctx, initial: param, handle }));
  return {
    refetch: () => handle.refetch(),
    unmount: () => root.unmount()
  };
}
export {
  mount
};
