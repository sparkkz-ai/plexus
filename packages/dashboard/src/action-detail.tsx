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
  stricter,
  targetRows,
  verifyAction,
} from "../../plexus/src/dashboard/shell/assets/approval-data.js";
import { shortId } from "../../plexus/src/dashboard/shell/assets/dom.js";
import { indicator } from "../../plexus/src/dashboard/shell/assets/outbox.js";
import { clockText } from "../../plexus/src/dashboard/shell/assets/time.js";
import { Bar, REJECT } from "./bar.tsx";
import { ELSEWHERE, History, OpenInDashboard, TooLong, Why } from "./frame.tsx";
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

/** Editing one of these puts it in the queue again. */
const EDITABLE = new Set(["submitted", "draft", "rejected"]);
const DISCARDABLE = new Set(["draft", "failed", "rejected"]);
const DISCARD = {
  label: "Discard…",
  question: "Why? (optional)",
  confirm: "Discard",
};

/** What an approved action came to. */
const outcome = (a: Action | undefined) =>
  a?.state === "failed"
    ? `Approved, but not sent: ${a.error?.reason ?? "it failed"}. It is in the outbox history.`
    : a?.state === "sending"
      ? "Approved. Sending now."
      : "Sent.";

type Checked = { ok: boolean; hash: string };
type Extra = {
  mode: string | null;
  schema: Schema;
};
type Schema = { properties?: Record<string, { type?: string }> } | null;
type Mode = "ask" | "auto";

export function ActionDetail({
  item: a,
  ctx,
  onDone,
  onReload,
  window: win,
}: DetailProps<Action>) {
  const waiting = a.state === "submitted";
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

  const ownChange = useChanged(`${a.content_sha256} ${a.state}`, () =>
    setMessage(waiting ? CHANGED : ELSEWHERE),
  );
  const text = exactText(a.content);
  const partial = text.length > LONG_CONTENT && !all;
  const title = actionTitle(a);
  const sendsAtOnce = extra.mode === "auto";

  /** Approves, or retries, exactly the content the page has checked. */
  async function send(command: "outbox.approve" | "outbox.retry") {
    setMessage("");
    try {
      ownChange(true);
      const { result } = await ctx.api.write(command, {
        id: a.id,
        content_sha256: check?.hash,
      });
      if (command === "outbox.approve") onDone(outcome(result));
      else await onReload();
    } catch (err) {
      ownChange(false);
      await onReload();
      const changed = isConflict(err) && "current" in (err.details ?? {});
      setMessage(changed ? CHANGED : failure(err));
    }
  }

  async function submit() {
    setMessage("");
    try {
      ownChange(true);
      await ctx.api.write("outbox.submit", { id: a.id });
      await onReload();
    } catch (err) {
      ownChange(false);
      setMessage(failure(err));
    }
  }

  async function discard(reason: string) {
    try {
      ownChange(true);
      await ctx.api.write("outbox.discard", {
        id: a.id,
        ...(reason ? { reason } : {}),
      });
      onDone("Discarded.");
    } catch (err) {
      ownChange(false);
      setMessage(failure(err));
    }
  }

  async function reject(note: string) {
    try {
      ownChange(true);
      await ctx.api.write("outbox.reject", { id: a.id, note });
      onDone("Sent back with your note.");
    } catch (err) {
      ownChange(false);
      setMessage(failure(err));
    }
  }

  async function save() {
    if (!draft) return;
    setMessage("");
    let next: Pick<Action, "content" | "target">;
    try {
      next = fromDraft(a, draft, extra.schema);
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
      ownChange(true);
      setDraft(null);
      try {
        await ctx.api.write("outbox.submit", { id: a.id });
      } catch (err) {
        ownChange(false);
        await onReload();
        setMessage(`Saved as a draft, but not submitted: ${failure(err)}`);
        return;
      }
      if (sendsAtOnce) onDone("Saved and sent.");
      else await onReload();
    } catch (err) {
      ownChange(false);
      setMessage(
        isConflict(err)
          ? "This changed while you were editing. Copy your text, then cancel and open it again."
          : failure(err),
      );
    }
  }

  function main() {
    const ready = check?.ok === true && !partial;
    if (waiting) {
      return {
        label: "Approve and send",
        ready,
        run: () => send("outbox.approve"),
      };
    }
    if (win) return undefined;
    if (a.state === "failed") {
      return { label: "Retry", ready, run: () => send("outbox.retry") };
    }
    if (a.state === "draft") {
      return {
        label: sendsAtOnce ? "Submit and send" : "Submit",
        ready,
        run: submit,
      };
    }
    return undefined;
  }

  if (win && waiting && text.length > LONG_CONTENT) {
    return <TooLong kind="action" id={a.id} />;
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
        <Outcome action={a} />
        {check && !check.ok && (waiting || a.state === "failed") && (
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
            {waiting &&
              extra.mode &&
              a.policy &&
              stricter(extra.mode as Mode, a.policy as Mode) !== a.policy && (
                <div>
                  <dt>Policy now</dt>
                  <dd>
                    Changed since this was submitted:{" "}
                    {modeText(extra.mode as Mode)}
                  </dd>
                </div>
              )}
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
                  {check === null
                    ? "checking"
                    : check.ok
                      ? "matches the content shown"
                      : "could not be verified"}
                </span>
              </dd>
            </div>
          </dl>
          <h2>Exact content</h2>
          <pre className="pa-exact" data-exact="">
            {partial ? text.slice(0, LONG_CONTENT) : text}
          </pre>
          <History
            ctx={ctx}
            kind="action"
            id={a.id}
            job={a.job}
            state={a.state}
          />
        </details>
      </div>
      <Bar
        version={a.content_sha256}
        primary={main()}
        onEdit={
          !win && EDITABLE.has(a.state)
            ? () => {
                setMessage("");
                setDraft(toDraft(a, extra.schema));
              }
            : undefined
        }
        choice={
          waiting
            ? { ...REJECT, run: reject }
            : !win && DISCARDABLE.has(a.state)
              ? { ...DISCARD, run: discard }
              : undefined
        }
        edit={
          draft
            ? {
                save: sendsAtOnce
                  ? "Save and send"
                  : waiting
                    ? "Save"
                    : "Save and submit",
                run: save,
                cancel: () => {
                  setMessage("");
                  setDraft(null);
                },
              }
            : undefined
        }
      >
        {win && <OpenInDashboard item={`action:${a.id}`} />}
      </Bar>
    </>
  );
}

/** What has become of an action that no longer waits. */
function Outcome({ action: a }: { action: Action }) {
  const state = indicator(a);
  const by = a.approval;
  if (a.state === "submitted") return null;
  return (
    <>
      <p data-indicator="">
        {state ?? STATES[a.state] ?? a.state}
        {a.error?.reason === "outcome unknown" && a.preview?.url && (
          <>
            {" · "}
            <SafeLink url={a.preview.url} />
          </>
        )}
        {a.result?.url && (
          <>
            {" · "}
            <SafeLink url={a.result.url} text="Open result" />
          </>
        )}
      </p>
      {a.state === "failed" && (
        <p className="pa-muted">
          Retry it as it is, or discard it and ask the agent for a new draft.
        </p>
      )}
      {by && by.via !== "auto" && (
        <div data-approval-record="">
          {by.via === "chat" ? (
            <>
              <p>
                Approved via chat. Words relayed by session{" "}
                {shortId(by.session ?? "")}:
              </p>
              <blockquote>{by.words}</blockquote>
              <p className="pa-muted">
                These words were reported by an agent; Plexus did not see you
                type them.
              </p>
            </>
          ) : (
            <p>
              Approved by you, {by.via}, {clockText(by.at)}
            </p>
          )}
          {by.note && <p>Note: {by.note}</p>}
        </div>
      )}
    </>
  );
}

const STATES: Record<string, string> = {
  draft: "A draft, not submitted yet",
  sent: "Sent",
  discarded: "Discarded",
};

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

function toDraft(a: Action, schema: Schema): Draft {
  const all = (v: Record<string, unknown>) =>
    Object.entries(v).map(([k, value]) => field(k, k, value));
  return {
    rev: a.rev,
    content: isFields(a.content)
      ? all(a.content)
      : [field("", "Text", a.content)],
    // Optional fields the agent left out can be filled in.
    target: targetKeys(a, schema).map((k) => field(k, k, a.target[k] ?? "")),
  };
}

const targetKeys = (a: Action, schema: Schema) => [
  ...new Set([
    ...Object.keys(schema?.properties ?? {}),
    ...Object.keys(a.target),
  ]),
];

function fromDraft(
  a: Action,
  d: Draft,
  schema: Schema,
): Pick<Action, "content" | "target"> {
  const value = (f: DraftField) => (f.json ? JSON.parse(f.text) : f.text);
  const all = (fields: DraftField[]) =>
    Object.fromEntries(fields.map((f) => [f.key, value(f)]));
  return {
    content: isFields(a.content) ? all(d.content) : value(d.content[0]),
    target: Object.fromEntries(
      d.target
        .filter((f) => f.text !== "" || Object.hasOwn(a.target, f.key))
        .map((f) => {
          const type = schema?.properties?.[f.key]?.type;
          const added = !Object.hasOwn(a.target, f.key);
          const json =
            f.json || (added && type !== undefined && type !== "string");
          return [f.key, value({ ...f, json })];
        }),
    ),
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
