// An outward action waiting for the user: what will be sent, where and why.
// Approve stays disabled until the page has hashed the content itself and
// found that it matches what it shows; it sends that hash.

import { useEffect, useState } from "react";
import {
  currentMode,
  exactText,
  LONG_CONTENT,
  modeText,
  shortHash,
  targetRows,
  verifyAction,
} from "../../plexus/src/dashboard/shell/assets/approval-data.js";
import { clockText } from "../../plexus/src/dashboard/shell/assets/time.js";
import { Bar } from "./bar.tsx";
import { Why } from "./frame.tsx";
import {
  Field,
  failure,
  isConflict,
  Markdown,
  SafeLink,
  useChanged,
  Warning,
} from "./parts.tsx";
import type { Action, DetailProps } from "./types.ts";

const NAMES: Record<string, string> = {
  github: "GitHub",
  jira: "Jira",
  confluence: "Confluence",
  slack: "Slack",
};
export const outletName = (id: string) => NAMES[id] ?? id;

const isFields = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/** What happens, from the integration's own preview, never the agent. */
export function actionTitle(a: Action): string {
  return (
    a.preview?.title ||
    a.preview?.target_label ||
    `${outletName(a.integration)} ${a.action}`
  );
}

const CHANGED = "The content changed after you opened it. Review it again.";

type Checked = { ok: boolean; hash: string };
type Extra = {
  mode: string | null;
  schema: { properties?: Record<string, unknown> } | null;
};

export function ActionDetail({
  item: a,
  ctx,
  onDone,
  onReload,
}: DetailProps<Action>) {
  const [check, setCheck] = useState<Checked | null>(null);
  const [extra, setExtra] = useState<Extra>({ mode: null, schema: null });
  const [all, setAll] = useState(false);
  const [message, setMessage] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    let live = true;
    setCheck(null);
    setAll(false);
    verifyAction(a)
      .catch(() => ({ ok: false, hash: "" }))
      .then((c) => live && setCheck(c));
    void Promise.all([
      ctx.api
        .read("policy.show", { outlet: a.integration })
        .then((r) =>
          currentMode(
            r.result.outlets.find(
              (o: { outlet: string }) => o.outlet === a.integration,
            ),
            a.action,
          ),
        )
        .catch(() => null),
      ctx.api
        .read("outbox.catalog", { integration: a.integration })
        .then(
          (r) =>
            r.result.actions.find(
              (x: { action: string }) => x.action === a.action,
            )?.target_schema ?? null,
        )
        .catch(() => null),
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
        content_sha256: check?.hash,
      });
      onDone("Sent.");
    } catch (err) {
      if (isConflict(err)) {
        await onReload();
        setMessage(CHANGED);
      } else setMessage(failure(err));
    }
  }

  async function reject(note: string) {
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
    let next: Pick<Action, "content" | "target">;
    try {
      next = fromDraft(a, draft);
    } catch (err) {
      setMessage(`Could not save: ${(err as Error).message}`);
      return;
    }
    try {
      await ctx.api.write("outbox.edit", {
        id: a.id,
        ...next,
        expect_rev: draft.rev,
      });
      // An edited action is a draft again, so it goes back in the queue.
      ownChange();
      setDraft(null);
      try {
        await ctx.api.write("outbox.submit", { id: a.id });
      } catch (err) {
        onDone(
          `Saved as a draft, but not submitted: ${failure(err)} It is in the outbox history.`,
        );
        return;
      }
      if (sendsAtOnce) onDone("Saved and sent.");
      else await onReload();
    } catch (err) {
      setMessage(
        isConflict(err)
          ? "This changed while you were editing. Copy your text, then cancel and open it again."
          : failure(err),
      );
    }
  }

  return (
    <>
      <div className="pa-body" data-approval={a.id} data-action-state={a.state}>
        <h1>{title}</h1>
        {a.preview?.target_label && a.preview.target_label !== title && (
          <p className="pa-where" data-preview-label="">
            <SafeLink url={a.preview.url} text={a.preview.target_label} />
          </p>
        )}
        <Why job={a.job} ctx={ctx}>
          {a.summary}
        </Why>
        {message && (
          <p className="pa-error" role="alert" data-approval-message="">
            {message}
          </p>
        )}
        {check && !check.ok && (
          <Warning>
            The content could not be verified, so it cannot be sent. Reload the
            page.
          </Warning>
        )}
        {(a.preview?.warnings ?? []).map((w) => (
          <Warning key={w}>{w}</Warning>
        ))}
        {draft ? (
          <Editor draft={draft} onChange={setDraft} />
        ) : (
          <>
            {(a.preview?.lines ?? []).length > 0 && (
              <ul className="pa-lines" data-preview-lines="">
                {a.preview?.lines?.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            )}
            <div className="pa-content" data-rendered="">
              <Content action={a} partial={partial} text={text} />
            </div>
            {partial && (
              <button type="button" onClick={() => setAll(true)}>
                Load all {text.length} characters
              </button>
            )}
          </>
        )}
        <details className="pa-details">
          <summary>Details</summary>
          <dl>
            {targetRows(a.target, extra.schema).map(([k, v]) => (
              <div key={k} data-target-field={k}>
                <dt>{k}</dt>
                <dd data-target-value="">
                  {k === "url" ? <SafeLink url={v} /> : v}
                </dd>
              </div>
            ))}
            <div>
              <dt>Policy</dt>
              <dd data-policy="">
                {outletName(a.integration)} {a.action}:{" "}
                {modeText(a.policy === "auto" ? "auto" : "ask")}
                {a.chat_approval &&
                  "; the orchestrator may also approve it from your words in chat"}
              </dd>
            </div>
            {(a.auto_skipped ?? []).map((r) => (
              <div key={`${r.rule}${r.reason}`}>
                <dt>Not automatic</dt>
                <dd>
                  Rule {r.rule ?? "(unnamed)"}: {r.reason}
                </dd>
              </div>
            ))}
            <div>
              <dt>Drafted</dt>
              <dd>{clockText(a.created)}</dd>
            </div>
            <div>
              <dt>SHA-256</dt>
              <dd>
                <code data-hash="" title={a.content_sha256}>
                  {shortHash(a.content_sha256)}
                </code>{" "}
                <span data-hash-status="">
                  {check?.ok ? "matches the content shown" : "not verified"}
                </span>
              </dd>
            </div>
          </dl>
          <h2>Exact content</h2>
          <pre className="pa-exact" data-exact="">
            {partial ? text.slice(0, LONG_CONTENT) : text}
          </pre>
        </details>
      </div>
      <Bar
        approve="Approve and send"
        version={a.content_sha256}
        ready={check?.ok === true && !partial}
        editing={draft !== null}
        saveLabel={sendsAtOnce ? "Save and send" : "Save"}
        onEdit={() => {
          setMessage("");
          setDraft(toDraft(a));
        }}
        onApprove={approve}
        onReject={reject}
        onSave={save}
        onCancelEdit={() => {
          setMessage("");
          setDraft(null);
        }}
      />
    </>
  );
}

function Content(props: { action: Action; partial: boolean; text: string }) {
  const { action: a, partial, text } = props;
  if (partial) return <Markdown text={text.slice(0, LONG_CONTENT)} />;
  if (typeof a.preview?.text === "string") {
    return <Markdown text={a.preview.text} />;
  }
  if (typeof a.content === "string") return <Markdown text={a.content} />;
  if (!isFields(a.content)) return <pre>{text}</pre>;
  return (
    <dl>
      {Object.entries(a.content).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>
            {typeof v === "string" ? (
              <Markdown text={v} />
            ) : (
              <pre>{JSON.stringify(v, null, 2)}</pre>
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Each editable text, by field; `json` marks one that is not plain text. */
type DraftField = { key: string; label: string; text: string; json: boolean };
/** `rev` is the one the user started from, so nobody's change is lost. */
type Draft = { rev: string; content: DraftField[]; target: DraftField[] };

const field = (key: string, label: string, v: unknown): DraftField => ({
  key,
  label,
  text: typeof v === "string" ? v : (JSON.stringify(v, null, 2) ?? ""),
  json: typeof v !== "string",
});

function toDraft(a: Action): Draft {
  const all = (v: Record<string, unknown>) =>
    Object.entries(v).map(([k, value]) => field(k, k, value));
  return {
    rev: a.rev,
    content: isFields(a.content)
      ? all(a.content)
      : [field("", "Text", a.content)],
    target: all(a.target),
  };
}

function fromDraft(a: Action, d: Draft): Pick<Action, "content" | "target"> {
  const value = (f: DraftField) => (f.json ? JSON.parse(f.text) : f.text);
  const all = (fields: DraftField[]) =>
    Object.fromEntries(fields.map((f) => [f.key, value(f)]));
  return {
    content: isFields(a.content) ? all(d.content) : value(d.content[0]),
    target: all(d.target),
  };
}

function Editor(props: { draft: Draft; onChange: (d: Draft) => void }) {
  const { draft, onChange } = props;
  const set = (part: "content" | "target", key: string, text: string) =>
    onChange({
      ...draft,
      [part]: draft[part].map((f) => (f.key === key ? { ...f, text } : f)),
    });
  return (
    <div className="pa-editor">
      {draft.content.map((f) => (
        <Field
          key={f.key}
          label={f.label}
          rows={f.text.length > 200 || f.key === "" ? 10 : 2}
          value={f.text}
          onChange={(text) => set("content", f.key, text)}
        />
      ))}
      <details>
        <summary>Change where it goes</summary>
        {draft.target.map((f) => (
          <Field
            key={f.key}
            label={f.label}
            value={f.text}
            onChange={(text) => set("target", f.key, text)}
          />
        ))}
      </details>
    </div>
  );
}
