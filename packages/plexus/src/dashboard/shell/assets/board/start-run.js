// "Start interactive run…" and "Start yolo session…" on the card menu
// (ux/board.md sections 3.2 and 1.4.2): a brief box and a Where choice, then
// `run.create --mode` and `session.start --role worker` with the user
// credential.

import { openDialog } from "../dialog.js";
import { h } from "../dom.js";
import { optionFields } from "../host-options.js";
import {
  jobWorktrees,
  placementOf,
  startModeRun,
  WHERE,
  YOLO_WARNING,
} from "../run-mode.js";
import { showToast } from "../toasts.js";

/** @typedef {import("../views.js").ViewContext} ViewContext */

/** The dialog text of each mode. */
const TEXT = {
  interactive: {
    title: "Start interactive run",
    label: "Brief (required)",
    button: "Start run",
    done: "Started interactive run",
  },
  yolo: {
    title: "Start yolo session",
    label: "Brief (optional)",
    button: "Start session",
    done: "Started yolo session",
  },
};

/** The select value that reveals the worktree path box. */
const OTHER = "";

/**
 * A labelled text box.
 * @param {string} label
 * @param {string} [value]
 * @returns {{ el: HTMLElement, input: HTMLInputElement }}
 */
function field(label, value = "") {
  const input = /** @type {HTMLInputElement} */ (
    h("input", { type: "text", value, spellcheck: "false" })
  );
  return { el: h("label", {}, label, input), input };
}

/**
 * Opens the brief dialog for a job and starts the run on Start.
 * @param {ViewContext} ctx
 * @param {string} job The job id.
 * @param {"interactive" | "yolo"} mode
 */
export function openStartRun(ctx, job, mode) {
  const text = TEXT[mode];
  const brief = /** @type {HTMLTextAreaElement} */ (
    h("textarea", {
      rows: 6,
      "aria-label": text.label,
      required: mode === "interactive" ? "" : null,
    })
  );
  const start = /** @type {HTMLButtonElement} */ (
    h("button", { type: "button", "data-px-write": "" }, text.button)
  );
  const failure = h("p", { class: "px-start-error", role: "alert" });
  failure.hidden = true;

  let where = "default";
  const radios = WHERE.map((w) => {
    const input = /** @type {HTMLInputElement} */ (
      h("input", {
        type: "radio",
        name: "px-start-where",
        value: w.id,
        checked: w.id === "default" ? "" : null,
      })
    );
    input.addEventListener("change", () => {
      where = w.id;
      showFields();
      sync();
    });
    return h("label", { class: "px-start-where" }, input, w.label);
  });

  // Existing worktree: the worktrees earlier sessions of the job ran in,
  // then any other path.
  const known = /** @type {HTMLSelectElement} */ (
    h("select", { "aria-label": "Worktree" })
  );
  const worktreePath = field("Worktree path");
  const worktreeBox = h("div", { class: "px-start-fields" }, known);
  const syncKnown = () => {
    worktreePath.el.hidden = known.options.length > 1 && known.value !== OTHER;
  };
  known.append(h("option", { value: OTHER }, "Other path…"));
  known.addEventListener("change", () => {
    syncKnown();
    sync();
  });
  worktreeBox.append(worktreePath.el);
  known.hidden = true;
  ctx.api
    .read("session.list", { job, limit: 200 })
    .then((reply) => {
      const paths = jobWorktrees(reply.result.items ?? []);
      known.replaceChildren(
        ...paths.map((p) => h("option", { value: p }, p)),
        h("option", { value: OTHER }, "Other path…"),
      );
      known.hidden = paths.length === 0;
      syncKnown();
      sync();
    })
    .catch(() => {});

  const folder = field("Folder path");
  const repo = field("Repository path");
  const branch = field("Branch", `iter/${job}-${mode}`);
  const base = field("Base", "origin/main");
  const folderBox = h("div", { class: "px-start-fields" }, folder.el);
  const newBox = h(
    "div",
    { class: "px-start-fields" },
    repo.el,
    branch.el,
    base.el,
  );
  const boxes = {
    worktree: worktreeBox,
    folder: folderBox,
    new_worktree: newBox,
  };
  const showFields = () => {
    for (const [id, box] of Object.entries(boxes)) box.hidden = id !== where;
  };
  showFields();
  syncKnown();

  const placement = () =>
    placementOf(where, {
      path:
        where === "worktree"
          ? known.hidden || known.value === OTHER
            ? worktreePath.input.value
            : known.value
          : folder.input.value,
      repo: repo.input.value,
      branch: branch.input.value,
      base: base.input.value,
    });
  const sync = () => {
    start.disabled =
      (mode === "interactive" && brief.value.trim() === "") ||
      placement() === null;
  };
  for (const el of [
    brief,
    ...[worktreePath, folder, repo, branch, base].map((f) => f.input),
  ]) {
    el.addEventListener("input", sync);
  }
  sync();

  // The host's own choices, as they stand for this job; none until they load,
  // and then a start uses the saved ones.
  const hostBox = h("details", { class: "px-start-host", hidden: true });
  /** @type {ReturnType<typeof optionFields> | null} */
  let hostFields = null;
  ctx.api
    .read("host.status", { job })
    .then(({ result }) => {
      if (!result.start_options?.length) return;
      hostFields = optionFields(result.start_options);
      hostBox.replaceChildren(
        h("summary", {}, `In ${result.name}`),
        hostFields.el,
      );
      hostBox.hidden = false;
    })
    .catch(() => {});

  /** The run a failed `session.start` left planned; a retry reuses it. */
  let created = "";
  start.addEventListener("click", async () => {
    if (start.disabled) return;
    start.disabled = true;
    failure.hidden = true;
    const started = await startModeRun(ctx, job, mode, brief.value, {
      placement: placement() ?? undefined,
      run: created || undefined,
      host: hostFields?.values(),
    });
    if (started?.session) {
      showToast(`${text.done}: ${job} run ${started.run}`);
      dialog.close();
      return;
    }
    if (started) created = started.run;
    if (started?.error) {
      failure.textContent = started.error;
      failure.hidden = false;
      showToast(started.error, { error: true });
    }
    sync();
  });
  const dialog = openDialog({
    title: `${text.title}: ${job}`,
    content: [
      h("label", {}, text.label, brief),
      h(
        "fieldset",
        { class: "px-start-place" },
        h("legend", {}, "Where"),
        ...radios,
      ),
      worktreeBox,
      folderBox,
      newBox,
      hostBox,
      mode === "yolo"
        ? h("p", { class: "px-start-warn", role: "note" }, YOLO_WARNING)
        : null,
      failure,
      h(
        "div",
        { class: "px-actions" },
        start,
        h(
          "button",
          { type: "button", onclick: () => dialog.close() },
          "Cancel",
        ),
      ),
    ].filter((x) => x !== null),
  });
  brief.focus();
}
