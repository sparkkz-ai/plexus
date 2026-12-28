// The questions about a job, at the bottom of its popup: one box that asks
// whoever knows most (`job.ask`), and the answers (`job.conversation`). It
// folds down to one line while the user reads the rest of the popup.

import { openLabel, openSession, readHost } from "../board/focus.js";
import { showMenu } from "../board/menu.js";
import { renderMarkdown } from "../chat/markdown.js";
import { h } from "../dom.js";
import { icon } from "../icons.js";
import { showToast } from "../toasts.js";

/**
 * @typedef {"worker" | "job_orchestrator" | "orchestrator" | "quick"} To
 * @typedef {{ to: To, session: string | null, name: string | null }} Target
 * @typedef {{ id: string, question: string | null, to: To, session: string | null,
 *   body: string, created: string, state: "waiting" | "answered" | "closed" | null }} Item
 */

/** @type {Record<To, { name: string, help: string }>} */
const WHO = {
  worker: {
    name: "Interactive worker",
    help: "Working on this job now. It may finish its current step first.",
  },
  job_orchestrator: {
    name: "Job orchestrator",
    help: "Runs this job and reads its workers' reports.",
  },
  orchestrator: {
    name: "Plexus orchestrator",
    help: "Knows every job, with less detail on each.",
  },
  quick: {
    name: "Read-only session",
    help: "Reads the card and the code. Interrupts nobody.",
  },
};

/** @param {Target} target */
export const targetName = (target) =>
  target.to === "quick" && !target.session
    ? "New read-only session"
    : WHO[target.to].name;

/** The job whose popup opens ready to type a question. */
let asking = "";

/**
 * Opens a job's popup with the cursor in its question box.
 * @param {string} job
 */
export function openAsk(job) {
  asking = job;
  location.hash = `#/card/job:${job}`;
}

/**
 * The conversation of one job. `el` goes under the popup's scrolling part.
 * @param {any} ctx
 * @param {string} job
 */
export function conversation(ctx, job) {
  /** @type {Target[]} */
  let targets = [];
  /** @type {Item[]} */
  let items = [];
  /** @type {To | null} The user's pick, kept while it can be asked. */
  let picked = null;
  /** The last item the user has seen; null until the first load. */
  let seen = /** @type {string | null} */ (null);
  let open = false;
  let sending = false;
  let host = { name: "the agent host", focus: "none" };

  const thread = h("div", { class: "px-ask-thread", "aria-live": "polite" });
  const last = h("span", {});
  const news = h("b", { class: "px-ask-new", hidden: true }, "New answer");
  const summary = h(
    "button",
    {
      type: "button",
      class: "px-ask-last",
      "aria-label": "Show the conversation",
      onclick: () => box.focus(),
    },
    icon("chat", 18),
    last,
    news,
    icon("up", 18),
  );
  const whoName = h("span", {});
  const who = h(
    "button",
    {
      type: "button",
      class: "px-ask-who",
      "aria-haspopup": "menu",
      onclick: () => choose(),
    },
    whoName,
    icon("open", 16),
  );
  const help = h("span", { class: "px-muted px-ask-help" });
  const goName = h("span", {});
  const go = h(
    "button",
    {
      type: "button",
      class: "px-part-button px-ask-go",
      onclick: () => {
        const target = current();
        if (!target?.session) return;
        void openSession(
          ctx,
          target.session,
          `${targetName(target)} of ${job}`,
        );
      },
    },
    icon("session", 16),
    goName,
  );
  const fold = h(
    "button",
    {
      type: "button",
      class: "px-icon-button",
      "aria-label": "Minimise the conversation",
      title: "Minimise",
      onclick: () => setOpen(false),
    },
    icon("open", 18),
  );
  const box = /** @type {HTMLTextAreaElement} */ (
    h("textarea", {
      rows: "1",
      maxlength: "8000",
      placeholder: "Where is this up to?",
      "aria-label": `Question about ${job}`,
      onfocus: () => setOpen(true),
      onkeydown: (/** @type {KeyboardEvent} */ e) => {
        if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        void send();
      },
    })
  );
  const button = /** @type {HTMLButtonElement} */ (
    h(
      "button",
      {
        type: "button",
        class: "px-ask-send",
        "data-px-write": "",
        onclick: () => void send(),
      },
      "Ask",
    )
  );
  const el = h(
    "section",
    {
      class: "px-ask",
      "aria-label": "Ask about this job",
      onclick: () => setOpen(true),
    },
    summary,
    thread,
    h("div", { class: "px-ask-to" }, "Ask", who, help, go, fold),
    h("div", { class: "px-ask-box" }, box, button),
  );
  // Minimise is inside the area whose click opens it.
  fold.addEventListener("click", (e) => e.stopPropagation());

  const current = () =>
    targets.find((t) => t.to === picked) ?? targets[0] ?? null;

  /** @param {boolean} on */
  function setOpen(on) {
    if (open === on) return;
    open = on;
    if (!on && el.contains(document.activeElement)) box.blur();
    draw();
    if (on) thread.scrollTop = thread.scrollHeight;
  }

  function choose() {
    const at = who.getBoundingClientRect();
    showMenu({
      x: at.left,
      y: at.bottom + 2,
      label: "Who to ask",
      returnFocus: () => who,
      items: targets.map((t) => ({
        label: `${targetName(t)}${t === current() ? " ✓" : ""}`,
        write: false,
        run: () => {
          picked = t.to;
          draw();
        },
      })),
    });
  }

  /** @param {Item} item */
  function message(item) {
    if (!item.question) {
      return [
        h("div", { class: "px-ask-message", "data-mine": "" }, item.body),
        item.state === "answered"
          ? null
          : h(
              "p",
              { class: "px-muted px-ask-state" },
              item.state === "closed"
                ? "The session ended without answering."
                : `Waiting for the ${WHO[item.to].name.toLowerCase().replace("plexus", "Plexus")}…`,
            ),
      ];
    }
    return [
      h(
        "div",
        { class: "px-ask-message" },
        h("small", { class: "px-muted" }, WHO[item.to].name),
        renderMarkdown(item.body, { softBreaks: true }),
      ),
    ];
  }

  let drawn = "";
  function draw() {
    el.toggleAttribute("data-open", open);
    const target = current();
    if (target) {
      whoName.textContent = targetName(target);
      help.textContent = WHO[target.to].help;
    }
    go.hidden = !target?.session;
    goName.textContent = openLabel(host);
    const newest = items.at(-1);
    if (open || seen === null) seen = newest?.id ?? "";
    news.hidden = !newest?.question || newest.id === seen;
    summary.hidden = open || !newest;
    last.textContent = newest?.body.split("\n", 1)[0] ?? "";
    // Redrawn only when it changed, so a selection in it survives.
    const now = JSON.stringify(items);
    if (now === drawn) return;
    drawn = now;
    thread.replaceChildren(...items.flatMap(message).filter((n) => n !== null));
    thread.scrollTop = thread.scrollHeight;
  }

  async function refetch() {
    const reply = await ctx.api
      .read("job.conversation", { id: job })
      .catch(() => null);
    if (!reply) return;
    ({ targets, items } = reply.result);
    draw();
  }

  async function send() {
    const question = box.value.trim();
    if (!question || sending) return;
    sending = true;
    button.disabled = true;
    const to = current()?.to;
    const res = await ctx.run(
      "job.ask",
      { id: job, question, ...(to ? { to } : {}) },
      { thing: `the question about ${job}` },
    );
    sending = false;
    button.disabled = false;
    // A failure shows as a toast; the question stays to try again.
    if (res && box.value.trim() === question) box.value = "";
    if (res?.instructions) showToast(res.instructions);
    await refetch();
  }

  void readHost(ctx.api).then((h) => {
    host = h;
    draw();
  });
  void refetch();
  draw();
  if (asking === job) queueMicrotask(() => setTimeout(() => box.focus()));
  asking = "";

  return {
    el,
    refetch,
    collapse: () => setOpen(false),
    unsaved: () => box.value.trim() !== "",
  };
}
