// A config change waiting for the user: its effects in plain words, then the
// changed text.

import { useState } from "react";
import { shortHash } from "../../plexus/src/dashboard/shell/assets/approval-data.js";
import {
  diffRows,
  fileKind,
  isMarkdown,
  orderFiles,
} from "../../plexus/src/dashboard/shell/assets/proposals-data.js";
import { clockText } from "../../plexus/src/dashboard/shell/assets/time.js";
import { Bar } from "./bar.tsx";
import { Why } from "./frame.tsx";
import {
  Field,
  failure,
  isConflict,
  Markdown,
  useChanged,
  Warning,
} from "./parts.tsx";
import type { DetailProps, Proposal, ProposalFile } from "./types.ts";

export function proposalTitle(p: Proposal): string {
  const effects = p.effects ?? [];
  if (effects.length === 1) return effects[0].text;
  return effects.length === 0
    ? "Change the layout or comments of your configuration"
    : `Change your configuration: ${effects.length} effects`;
}

/** The texts typed over the version `sha256`, by path. */
type Drafts = { sha256: string; texts: Record<string, string> };

const CHANGED = "The proposal changed after you opened it. Review it again.";

export function ProposalDetail({
  item: p,
  ctx,
  onDone,
  onReload,
}: DetailProps<Proposal>) {
  const [message, setMessage] = useState("");
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const ownChange = useChanged(p.sha256, () => setMessage(CHANGED));
  const effects = p.effects ?? [];
  const files = orderFiles(p.files) as ProposalFile[];
  const editable = files.filter((f) => f.text !== undefined);
  const plain = effects.filter((e) => !e.loosens);

  async function apply() {
    setMessage("");
    try {
      const { result } = await ctx.api.write("config.applyProposal", {
        id: p.id,
        confirm: p.sha256,
      });
      const restart: string[] = result.restart ?? [];
      onDone(
        restart.length
          ? `Applied. Restart Plexus to use the new ${restart.join(", ")}.`
          : "Applied.",
      );
    } catch (err) {
      const paths = isConflict(err)
        ? (err.details as { paths?: string[] }).paths
        : undefined;
      if (paths?.length) {
        setMessage(
          `${paths.join(", ")} changed since this was proposed. Reject it, so the agent proposes it again.`,
        );
      } else if (isConflict(err)) {
        await onReload();
        setMessage(CHANGED);
      } else setMessage(failure(err));
    }
  }

  async function reject(note: string) {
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
        if (text === undefined || text === f.text) continue;
        const { result } = await ctx.api.write("config.editProposal", {
          id: p.id,
          confirm,
          path: f.path,
          text,
        });
        confirm = result.sha256;
        ownChange();
      }
      setDrafts(null);
      await onReload();
    } catch (err) {
      setMessage(failure(err));
      // An earlier file may be saved: go on from its new hash.
      if (confirm !== drafts.sha256) {
        setDrafts({ ...drafts, sha256: confirm });
        await onReload();
      }
    }
  }

  return (
    <>
      <div className="pa-body" data-proposal={p.id}>
        <h1>{proposalTitle(p)}</h1>
        <Why job={p.job} ctx={ctx}>
          {p.reason}
        </Why>
        {message && (
          <p className="pa-error" role="alert">
            {message}
          </p>
        )}
        {effects
          .filter((e) => e.loosens)
          .map((e) => (
            <Warning key={e.text}>
              <strong>Less safe:</strong> {e.text}
            </Warning>
          ))}
        {effects.length > 1 && plain.length > 0 && (
          <ul className="pa-lines">
            {plain.map((e) => (
              <li key={e.text}>{e.text}</li>
            ))}
          </ul>
        )}
        {p.restart && (
          <p className="pa-muted" data-restart="">
            {p.restart.length > 0
              ? `Needs a restart for ${p.restart.join(", ")}.`
              : "In effect at once. No restart needed."}
          </p>
        )}
        {drafts
          ? editable.map((f) => (
              <div className="pa-editor" key={f.path}>
                <Field
                  label={fileKind(f.path)}
                  rows={18}
                  mono
                  value={drafts.texts[f.path] ?? f.text ?? ""}
                  onChange={(text) =>
                    setDrafts({
                      ...drafts,
                      texts: { ...drafts.texts, [f.path]: text },
                    })
                  }
                />
              </div>
            ))
          : files.map((f) => (
              <File
                key={f.path}
                file={f}
                open={
                  files.length === 1 &&
                  (effects.length === 0 || !/\.yaml$/.test(f.path))
                }
              />
            ))}
        <details className="pa-details">
          <summary>Details</summary>
          <dl>
            <div>
              <dt>Policy</dt>
              <dd>
                {p.tier === "protected"
                  ? "Always needs your approval"
                  : "Needs your approval"}
              </dd>
            </div>
            <div>
              <dt>Proposed</dt>
              <dd>
                {clockText(p.created)} as <code>{p.name}</code>
              </dd>
            </div>
            <div>
              <dt>SHA-256</dt>
              <dd>
                <code title={p.sha256}>{shortHash(p.sha256)}</code>
              </dd>
            </div>
          </dl>
        </details>
      </div>
      <Bar
        approve="Approve this change"
        version={p.sha256}
        ready
        editing={drafts !== null}
        saveLabel="Save"
        onEdit={
          editable.length > 0
            ? () => {
                setMessage("");
                setDrafts({ sha256: p.sha256, texts: {} });
              }
            : undefined
        }
        onApprove={apply}
        onReject={reject}
        onSave={save}
        onCancelEdit={() => {
          setMessage("");
          setDrafts(null);
        }}
      />
    </>
  );
}

const CHANGE = { add: "New", modify: "Changed", delete: "Deleted" };

function File({ file: f, open }: { file: ProposalFile; open: boolean }) {
  const asText = f.change === "add" && isMarkdown(f.path) && f.text;
  return (
    <details className="pa-file" data-file={f.path} open={open}>
      <summary>
        {CHANGE[f.change]}: {fileKind(f.path)}
      </summary>
      {asText ? (
        <div className="pa-content">
          <Markdown text={asText.replace(/^---\n[\s\S]*?\n---\n/, "")} />
        </div>
      ) : (
        <Diff text={f.diff} />
      )}
    </details>
  );
}

function Diff({ text }: { text: string }) {
  return (
    <div className="pa-diff" data-diff="">
      {diffRows(text).map((r, i) =>
        r.kind === "hunk" ? (
          i > 0 && (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows never move
            <div key={i} className="pa-diff-gap">
              …
            </div>
          )
        ) : (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows never move
          <div key={i} className={`pa-diff-${r.kind}`}>
            <span className="pa-diff-mark">{r.marker}</span>
            <span>{r.text}</span>
          </div>
        ),
      )}
    </div>
  );
}
