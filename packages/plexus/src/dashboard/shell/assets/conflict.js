// The stale-revision conflict dialog (ux/README.md section 10).

import * as api from "./api.js";
import { h, shortId } from "./dom.js";
import { errorText } from "./errors.js";
import { showToast } from "./toasts.js";

/**
 * "3 s ago" and the like, for the latest change.
 * @param {string} ts
 * @param {number} now
 */
function ago(ts, now) {
  const s = Math.max(0, Math.round((now - Date.parse(ts)) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleString();
}

/**
 * Who changed the job last: "session 3W1Z6Y0D (3 s ago)".
 * @param {string | undefined} job
 * @returns {Promise<string>}
 */
async function lastActor(job) {
  if (!job) return "someone";
  try {
    const { result } = await api.read("event.list", { job, limit: 1 });
    const event = result.items?.[0];
    if (!event) return "someone";
    const actor = event.actor ?? {};
    const who = actor.session
      ? `session ${shortId(actor.session)}`
      : actor.credential === "user"
        ? "you"
        : String(actor.credential ?? "someone");
    return `${who} (${ago(event.ts, Date.now())})`;
  } catch {
    return "someone";
  }
}

/**
 * Shows the dialog and resolves with the user's choice.
 * @param {{ what: string, actor: string, yours: string, current: string }} parts
 * @returns {Promise<"current" | "replace">}
 */
function ask(parts) {
  return new Promise((resolve) => {
    const opener = document.activeElement;
    const close = (/** @type {"current" | "replace"} */ choice) => {
      overlay.remove();
      if (opener instanceof HTMLElement) opener.focus();
      resolve(choice);
    };
    const copy = () => {
      void navigator.clipboard?.writeText(parts.yours).catch(() => {});
    };
    const dialog = h(
      "div",
      {
        class: "px-dialog",
        role: "dialog",
        "aria-modal": "true",
        "aria-labelledby": "px-conflict-title",
      },
      h(
        "h2",
        { id: "px-conflict-title" },
        "This changed while you were editing",
      ),
      h("p", {}, `${parts.what} was changed by ${parts.actor}.`),
      h(
        "div",
        { class: "px-conflict-texts" },
        h("section", {}, h("h3", {}, "Your text"), h("pre", {}, parts.yours)),
        h(
          "section",
          {},
          h("h3", {}, "Current text"),
          h("pre", {}, parts.current),
        ),
      ),
      h(
        "div",
        { class: "px-dialog-actions" },
        h(
          "button",
          { type: "button", onclick: () => close("current") },
          "Use the current text",
        ),
        h(
          "button",
          { type: "button", onclick: () => close("replace") },
          "Replace it with mine",
        ),
        h("button", { type: "button", onclick: copy }, "Copy my text"),
      ),
    );
    const overlay = h("div", { class: "px-overlay" }, dialog);
    document.body.append(overlay);
    dialog.querySelector("button")?.focus();
  });
}

/**
 * @typedef {object} EditOptions
 * @property {string} command `job.setSection`, `job.setCharter`,
 *   `job.setFields`, `job.move` or `outbox.edit`.
 * @property {Record<string, unknown>} args Without `expect_rev`.
 * @property {string} expectRev The `rev` the page loaded.
 * @property {() => Promise<string>} current Loads the current text.
 * @property {string} what What changed, for the dialog: `"Where I am" on node22`.
 * @property {string} [job] The job whose latest event names the actor.
 * @property {string} [yours] The user's text; `args.text` by default.
 *
 * @typedef {{ status: "saved", result: any } | { status: "current", text: string } | { status: "failed", code: string }} EditOutcome
 */

/**
 * Sends an edit with `expect_rev`. A `conflict` opens the dialog; the edit
 * is sent again only when the user chooses "Replace it with mine", with
 * `expect_rev` set to `details.current_rev`.
 * @param {EditOptions} options
 * @param {(err: unknown) => void} onError Reports any other failure.
 * @returns {Promise<EditOutcome>}
 */
export async function saveEdit(options, onError) {
  let rev = options.expectRev;
  for (;;) {
    try {
      const { result } = await api.write(options.command, {
        ...options.args,
        expect_rev: rev,
      });
      return { status: "saved", result };
    } catch (err) {
      if (!(err instanceof api.ApiError) || err.code !== "conflict") {
        onError(err);
        return {
          status: "failed",
          code: err instanceof api.ApiError ? err.code : "network",
        };
      }
      const [current, actor] = await Promise.all([
        options.current(),
        lastActor(options.job),
      ]);
      const choice = await ask({
        what: options.what,
        actor,
        yours: options.yours ?? String(options.args.text ?? ""),
        current,
      });
      if (choice === "current") return { status: "current", text: current };
      rev = String(err.details.current_rev ?? rev);
    }
  }
}

/**
 * @typedef {object} FieldsOptions
 * @property {string} command `job.setFields`.
 * @property {{ id: string, rev: number | string }} job The job as loaded.
 * @property {(job: any) => Record<string, unknown> | null} build The
 *   arguments (without `expect_rev`) for a job state; null when the change
 *   no longer applies to it.
 * @property {() => Promise<any>} reload Loads the current job (`job.show`).
 *
 * @typedef {{ status: "saved", result: any }
 *   | { status: "stale", message: string }
 *   | { status: "failed", err: unknown }} FieldsOutcome
 */

/**
 * Sends a small field edit with `expect_rev`. On a `conflict` it reloads the
 * job and sends the edit once more, rebuilt for the current state, when the
 * change still applies. It never retries a second conflict: the outcome is
 * `stale` with a message to show.
 * @param {FieldsOptions} options
 * @returns {Promise<FieldsOutcome>}
 */
export async function saveFields(options) {
  /** @param {Record<string, unknown>} args @param {unknown} rev */
  const send = (args, rev) =>
    api.write(options.command, { ...args, expect_rev: rev });
  const first = options.build(options.job);
  if (first === null) return { status: "saved", result: undefined };
  try {
    const { result } = await send(first, options.job.rev);
    return { status: "saved", result };
  } catch (err) {
    if (!(err instanceof api.ApiError) || err.code !== "conflict") {
      return { status: "failed", err };
    }
  }
  let fresh;
  try {
    fresh = await options.reload();
  } catch (err) {
    return { status: "failed", err };
  }
  const again = options.build(fresh);
  if (again === null) {
    return {
      status: "stale",
      message: `Not saved: ${options.job.id} changed meanwhile and this change no longer applies.`,
    };
  }
  try {
    const { result } = await send(again, fresh.rev);
    return { status: "saved", result };
  } catch (err) {
    if (err instanceof api.ApiError && err.code === "conflict") {
      return {
        status: "stale",
        message: `Not saved: ${options.job.id} changed again while saving. Try again.`,
      };
    }
    return { status: "failed", err };
  }
}

/**
 * Shows the toast for a field edit that did not save. A network failure and
 * a 401 are reported elsewhere.
 * @param {FieldsOutcome} out
 * @param {string} thing What a `not_found` refers to ("Job node22").
 * @returns {boolean} True when the edit saved.
 */
export function reportFields(out, thing) {
  if (out.status === "saved") return true;
  if (out.status === "stale") {
    showToast(out.message, { error: true });
  } else if (out.err instanceof api.ApiError) {
    if (out.err.status !== 401) {
      showToast(
        errorText({ ...out.err, message: out.err.message }, { thing }),
        { error: true },
      );
    }
  } else if (!(out.err instanceof api.NetworkError)) {
    showToast(String(out.err), { error: true });
  }
  return false;
}
