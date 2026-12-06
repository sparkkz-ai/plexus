// Start work on a triaged job, and Start review on a GitHub pull request item
// (UI-7). For an `alert` or a `review` job the button asks the orchestrator
// to run the job: it sends the same `request` mail as "Ask orchestrator…",
// linked to the job (the card shows Pending until the request is answered),
// and does not change the status. For every other type it moves the job to
// Active (a `fyi` becomes a `task` in the same call).

import { showToast } from "../toasts.js";

/** @typedef {import("../views.js").ViewContext} ViewContext */

/** What each type's Start button is called. */
const LABELS = /** @type {Record<string, string>} */ ({
  alert: "Start investigation",
  review: "Start review",
});

/** The request the orchestrator gets, by job type. */
const REQUESTS = /** @type {Record<string, (id: string) => string>} */ ({
  alert: (id) =>
    `Start the investigation for alert job ${id} per my playbook; move it to Active when running`,
  review: (id) => `Start the PR review for job ${id} per my playbook`,
});

/** @param {string} type The job type. */
export const startLabel = (type) => LABELS[type] ?? "Start work";

/**
 * True when Start sends the orchestrator a request instead of moving the job.
 * @param {string} type
 */
export const startsByRequest = (type) => type in REQUESTS;

/**
 * Sends the orchestrator the start request for a job.
 * @param {ViewContext} ctx
 * @param {string} id The job id.
 * @param {string} type `alert` or `review`.
 * @returns {Promise<boolean>} Whether it was sent.
 */
export async function sendStartRequest(ctx, id, type) {
  const sent = await ctx.run(
    "mail.send",
    {
      to: "role:orchestrator",
      kind: "request",
      subject: `job:${id}`,
      body: REQUESTS[type](id),
      job: id,
    },
    { thing: id },
  );
  if (sent === undefined) return false;
  showToast(
    `Asked the orchestrator to start the ${type === "alert" ? "investigation" : "review"}: ${id}`,
  );
  return true;
}

/**
 * Starts work on a job: a request for `alert` and `review`, else a move to
 * Active (`fyi` becomes `task`).
 * @param {ViewContext} ctx
 * @param {string} id
 * @param {string} type
 * @returns {Promise<boolean>} Whether it was done.
 */
export async function startJob(ctx, id, type) {
  if (startsByRequest(type)) return sendStartRequest(ctx, id, type);
  const moved = await ctx.run(
    "job.move",
    { id, status: "active", ...(type === "fyi" ? { type: "task" } : {}) },
    { thing: id },
  );
  return moved !== undefined;
}

/** @param {string} title */
function slug(title) {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
}

/**
 * True for a GitHub pull request item, which gets Start review.
 * @param {{ source?: string, kind?: string | null, itemKind?: string | null }} item
 *   An inbox item, or an inbox card (`kind` is `inbox:<source>`, `itemKind`).
 */
export function isPullRequest(item) {
  const source = item.source ?? String(item.kind ?? "").replace(/^inbox:/, "");
  const kind = item.itemKind !== undefined ? item.itemKind : item.kind;
  return source === "github" && kind === "pr";
}

/**
 * `Review <repo>#<n> <title>` for a pull request item whose key is
 * `<owner>/<repo>#<n>`.
 * @param {{ key?: string, title: string }} item
 */
export function reviewTitle(item) {
  const key = String(item.key ?? "");
  const short = key.includes("#") ? key.slice(key.lastIndexOf("/") + 1) : key;
  return `Review ${short ? `${short} ` : ""}${item.title}`.slice(0, 300);
}

/**
 * Creates a review job from a pull request item and asks the orchestrator
 * to start the review.
 * @param {ViewContext} ctx
 * @param {{ id: string, key?: string, title: string }} item
 * @returns {Promise<boolean>} Whether the job was created.
 */
export async function startReview(ctx, item) {
  const title = reviewTitle(item);
  const id = slug(title);
  const made = await ctx.run("inbox.accept", {
    id: item.id,
    create: { id, title, type: "review" },
  });
  if (made === undefined) return false;
  await sendStartRequest(ctx, id, "review");
  return true;
}
