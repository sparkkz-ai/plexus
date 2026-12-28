// Every config file the user may change, with an editor. Saving says what
// the change does and asks first.

import { useEffect, useRef, useState } from "react";
import { confirmDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { h } from "../../../plexus/src/dashboard/shell/assets/dom.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { failure } from "../parts.tsx";
import type { Effect } from "../types.ts";
import { Panel, type TabProps, useWatch, Write } from "./parts.tsx";

/** `sha256` is null for a file that does not exist yet. */
type OpenFile = {
  path: string;
  sha256: string | null;
  text: string;
  built_in_changed?: boolean;
  built_in_text?: string;
};
type Listed = { path: string; built_in_changed?: boolean };

const NEW_FILE = "+new";

/** What a file that is not there yet starts with, by its path. */
const STARTS: Record<string, string> = {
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
`,
};

/** What a change does, for the dialog that asks. */
const effectList = (effects: Effect[]) =>
  effects.length === 0
    ? "Only comments or layout change."
    : h(
        "ul",
        { class: "px-effects" },
        effects.map((e) =>
          h(
            "li",
            { class: e.loosens ? "px-warn-text" : null },
            e.loosens && h("strong", {}, "Less safe: "),
            e.text,
          ),
        ),
      );

export function Files(props: TabProps) {
  const { ctx, query, watch } = props;
  const [files, setFiles] = useState<Listed[]>([]);
  const [open, setOpen] = useState<OpenFile | null>(null);
  const [text, setText] = useState("");
  const [status, setStatus] = useState("");
  const newPath = useRef<HTMLInputElement>(null);
  /** The file asked for last: an answer for another one is dropped. */
  const wanted = useRef("");
  const isNew = open?.sha256 === null;
  const dirty = open !== null && text !== open.text;
  const fail = (err: unknown) => setStatus(failure(err));

  const show = (file: OpenFile, typed = file.text) => {
    setOpen(file);
    setText(typed);
  };
  const load = async (path: string) => {
    wanted.current = path;
    const reply = await ctx.api.read("config.files", { path });
    if (wanted.current === path) show(reply.result.files[0]);
  };
  const list = async (): Promise<Listed[]> => {
    const { result } = await ctx.api.read("config.files", {});
    setFiles(result.files);
    return result.files;
  };
  /** Opens a file, or starts it when it is not there. */
  const openPath = async (path: string) => {
    wanted.current = path;
    const there = (await list()).some((f) => f.path === path);
    if (wanted.current !== path) return;
    if (there) return load(path);
    wanted.current = NEW_FILE;
    show({ path, sha256: null, text: "" }, STARTS[path] ?? "");
  };
  useEffect(() => {
    if (isNew && newPath.current) {
      newPath.current.value = open.path;
      if (!open.path) newPath.current.focus();
    }
  }, [isNew, open]);
  // The first read opens a file; later ones only refresh the list.
  const started = useRef(false);
  useWatch(watch, () => {
    const first = !started.current;
    started.current = true;
    const path = query.path ?? "plexus.yaml";
    void (first ? openPath(path) : list()).catch(fail);
  });

  const choose = (path: string) => {
    // biome-ignore lint/suspicious/noAlert: the page's own dialogs cannot wait here
    if (dirty && !confirm("Discard the changes you have not saved?")) return;
    setStatus("");
    if (path === NEW_FILE) {
      wanted.current = NEW_FILE;
      show({ path: "", sha256: null, text: "" });
    } else void load(path).catch(fail);
  };

  /** Checks the change, says what it does, then writes it. */
  const review = async (next: string | null) => {
    if (!open) return;
    const path = isNew ? (newPath.current?.value.trim() ?? "") : open.path;
    const args = { path, text: next, base_sha256: open.sha256 };
    const word = next === null ? "Delete" : "Save";
    setStatus("");
    try {
      const check = await ctx.api.write("config.saveFile", {
        ...args,
        dry_run: true,
      });
      const sure = await confirmDialog({
        title: `${word} ${path}?`,
        content: [effectList(check.result.effects)],
        label: word,
      });
      if (!sure) return;
      const { result } = await ctx.api.write("config.saveFile", args);
      showToast(next === null ? "Deleted." : "Saved.");
      await openPath(next === null ? "plexus.yaml" : path);
      setStatus(
        result.restart.length
          ? `Restart Plexus to use the new ${result.restart.join(", ")}.`
          : "In effect now.",
      );
    } catch (err) {
      fail(err);
    }
  };

  /** Saves the file as it is on disk, which takes the notice away. */
  const keep = async () => {
    if (!open) return;
    try {
      await ctx.api.write("config.saveFile", {
        path: open.path,
        text: open.text,
        base_sha256: open.sha256,
      });
      setOpen({ ...open, built_in_changed: false });
      await list();
    } catch (err) {
      fail(err);
    }
  };

  return (
    <Panel
      title="Everything Plexus reads from your config folder"
      note="Each save is checked first and kept in the folder's history. Settings for this computer only (config/local.yaml) and secrets are not shown."
    >
      <div className="pt-file">
        <select
          aria-label="File"
          value={isNew ? NEW_FILE : (open?.path ?? "")}
          onChange={(e) => choose(e.target.value)}
        >
          {files.map((f) => (
            <option key={f.path} value={f.path}>
              {f.path}
              {f.built_in_changed ? " (built-in changed)" : ""}
            </option>
          ))}
          <option value={NEW_FILE}>New file…</option>
        </select>
        {isNew && (
          <input
            ref={newPath}
            type="text"
            aria-label="Path of the new file"
            placeholder="custom/fragments/my-notes.md"
          />
        )}
      </div>
      {open?.built_in_changed && (
        <div className="pt-warning">
          <p>The built-in version changed since you wrote this.</p>
          <Write onClick={keep}>Keep mine</Write>
          <details>
            <summary>Show the built-in version</summary>
            <pre className="px-config-built-in">{open.built_in_text}</pre>
          </details>
        </div>
      )}
      <textarea
        aria-label="Text"
        className="px-config-text pt-code"
        spellCheck={false}
        rows={24}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="pt-tools">
        <Write primary disabled={!dirty} onClick={() => review(text)}>
          Review and save…
        </Write>
        {open && !isNew && open.path !== "plexus.yaml" && (
          <Write onClick={() => review(null)}>Delete…</Write>
        )}
        <p role="status" className="px-config-status">
          {status}
        </p>
      </div>
    </Panel>
  );
}
