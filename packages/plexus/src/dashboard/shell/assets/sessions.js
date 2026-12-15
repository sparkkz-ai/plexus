// The Sessions view, `#/sessions` (ux/sessions-chat.md section 1): role
// leases, agent sessions with unread and overdue mail, and runs. Filters
// `?state=live` (the default) and `?job=<id>` are read from the route.

import { createStartOrchestrator } from "./chat/start-orchestrator.js";
import { openDialog } from "./dialog.js";
import { h, shortId } from "./dom.js";
import { mailboxControls } from "./mailbox.js";
import { runCellText, runModes, sessionMode } from "./run-mode.js";
import {
  canRelease,
  disabledHosts,
  overdueText,
  releaseText,
  roleRows,
} from "./sessions-data.js";

/**
 * @typedef {import("./views.js").View} View
 * @typedef {import("./views.js").ViewContext} ViewContext
 */

const EMPTY =
  "No agent sessions are running. Start the orchestrator in your agent host.";
const REFETCH_ON = ["session.", "run.", "lease.", "message.", "plugin."];

function addStyles() {
  if (document.querySelector('link[href="/assets/sessions.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/sessions.css" }),
  );
}

/**
 * `08:02` today, else the weekday (`Tue`).
 * @param {string | null} iso
 */
function when(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  return d.toLocaleDateString([], { weekday: "short" });
}

/** @param {string} id */
function idCell(id) {
  return h(
    "td",
    {},
    h("span", { title: id }, shortId(id)),
    " ",
    h(
      "button",
      {
        type: "button",
        class: "px-copy",
        "aria-label": `Copy ${id}`,
        onclick: () => void navigator.clipboard?.writeText(id).catch(() => {}),
      },
      "Copy",
    ),
  );
}

/** @param {string | null} job */
function jobLink(job) {
  return job ? h("a", { href: `#/card/job:${job}` }, job) : "—";
}

/** @type {View} */
export const sessionsView = {
  title: "Sessions",
  mount(el, route, ctx) {
    addStyles();
    const filter = {
      live: true,
      job: route.query.job ?? "",
    };
    /** @type {Set<string>} */
    const jobs = new Set(filter.job ? [filter.job] : []);
    const body = h("div");
    const stateSelect = /** @type {HTMLSelectElement} */ (
      h(
        "select",
        {
          onchange: () => {
            filter.live = stateSelect.value === "live";
            void screen.refetch();
          },
        },
        h("option", { value: "live" }, "live"),
        h("option", { value: "all" }, "All"),
      )
    );
    stateSelect.value = filter.live ? "live" : "all";
    const jobSelect = /** @type {HTMLSelectElement} */ (
      h("select", {
        onchange: () => {
          filter.job = jobSelect.value;
          void screen.refetch();
        },
      })
    );
    function fillJobs() {
      jobSelect.replaceChildren(
        h("option", { value: "" }, "any"),
        ...[...jobs].sort().map((j) => h("option", { value: j }, j)),
      );
      jobSelect.value = filter.job;
    }
    fillJobs();

    el.append(
      h(
        "section",
        { class: "px-sessions", "aria-label": "Sessions" },
        h(
          "div",
          { class: "px-sessions-head" },
          h("h1", {}, "Sessions"),
          h("label", {}, "State ", stateSelect),
          h("label", {}, "Job ", jobSelect),
        ),
        body,
      ),
    );

    /**
     * @param {any} s
     */
    function confirmRelease(s) {
      const dialog = openDialog({
        title: "Release session",
        content: [
          h("p", {}, releaseText(s)),
          h(
            "div",
            { class: "px-dialog-actions" },
            h(
              "button",
              {
                type: "button",
                "data-px-write": true,
                onclick: async () => {
                  dialog.close();
                  await ctx.run(
                    "session.release",
                    { session: s.id, children: "keep" },
                    { thing: "The session" },
                  );
                  void screen.refetch();
                },
              },
              "End session",
            ),
            h(
              "button",
              { type: "button", onclick: () => dialog.close() },
              "Cancel",
            ),
          ),
        ],
      });
    }

    /**
     * @param {any} r a run.list item
     * @param {"brief" | "report"} part
     * @param {HTMLElement} resultCell
     */
    async function openRun(r, part, resultCell) {
      const run = await ctx.run(
        "run.show",
        { job: r.job, run: r.run },
        { read: true, thing: "The run" },
      );
      if (!run) return;
      if (run.report) resultCell.textContent = run.report.result;
      const text =
        part === "brief"
          ? run.brief
          : run.report
            ? run.report.body
            : "No report yet.";
      openDialog({
        title: `${r.job} run ${r.run}: ${part}`,
        className: "px-run-doc",
        content: [
          part === "report" && run.report
            ? h("p", {}, `Result: ${run.report.result}`)
            : null,
          h("pre", {}, text),
        ].filter((x) => x !== null),
      });
    }

    /** @param {any} data */
    function render(data) {
      for (const s of [...data.sessions, ...data.leases]) {
        if (s.job) jobs.add(s.job);
      }
      for (const r of data.runs) jobs.add(r.job);
      const modes = runModes(data.runs);
      fillJobs();
      /** @type {(Node | string)[]} */
      const out = [];
      for (const id of data.disabled) {
        out.push(
          h(
            "p",
            { class: "px-sessions-warn", role: "status" },
            `Host plugin ${id} is disabled. See Settings > Plugins.`,
          ),
        );
      }

      out.push(
        h("h2", {}, "Roles"),
        h(
          "ul",
          { class: "px-roles" },
          roleRows(data.leases).map(({ lease, holder }) =>
            h(
              "li",
              { "data-testid": "role-row" },
              h("span", { class: "px-role-name" }, lease),
              " ",
              holder
                ? `held by ${shortId(holder.id)} · ${holder.state} · ${holder.host} · since ${when(holder.started)}`
                : h(
                    "span",
                    { class: "px-sessions-warn" },
                    "no live holder",
                    lease === "orchestrator"
                      ? [" ", createStartOrchestrator({ api: ctx.api }).el]
                      : null,
                  ),
            ),
          ),
        ),
        h("h2", {}, "Sessions"),
      );

      if (data.sessions.length === 0) {
        out.push(h("p", { class: "px-empty" }, EMPTY));
      } else {
        out.push(
          h(
            "table",
            { class: "px-table" },
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                [
                  "Id",
                  "Role",
                  "Job",
                  "Run",
                  "State",
                  "Host",
                  "Started",
                  "Unread",
                  "",
                ].map((t) => h("th", { scope: "col" }, t)),
              ),
            ),
            h(
              "tbody",
              {},
              data.sessions.map((/** @type {any} */ s) =>
                h(
                  "tr",
                  { "data-testid": "session-row" },
                  idCell(s.id),
                  h(
                    "td",
                    {},
                    s.role,
                    s.action
                      ? [
                          " ",
                          h(
                            "a",
                            { href: `#/action/${s.action}`, title: s.action },
                            `(${shortId(s.action)})`,
                          ),
                        ]
                      : null,
                  ),
                  h("td", {}, jobLink(s.job)),
                  h("td", {}, runCellText(s.run, sessionMode(s, modes))),
                  h(
                    "td",
                    { class: s.state === "lost" ? "px-sessions-warn" : null },
                    s.state,
                  ),
                  h("td", {}, s.host),
                  h(
                    "td",
                    {},
                    when(s.started),
                    s.ended ? ` – ${when(s.ended)}` : null,
                  ),
                  h("td", {}, String(s.unacked)),
                  h(
                    "td",
                    {},
                    canRelease(s)
                      ? h(
                          "button",
                          {
                            type: "button",
                            "data-px-write": true,
                            onclick: () => confirmRelease(s),
                          },
                          "Release",
                        )
                      : null,
                  ),
                ),
              ),
            ),
          ),
        );
        for (const s of data.sessions) {
          if (!s.delivery_overdue) continue;
          out.push(
            h(
              "p",
              { class: "px-sessions-danger" },
              `⚠ ${shortId(s.id)}: ${overdueText(data.overdueAfter)} `,
              ...mailboxControls(
                ctx,
                `session:${s.id}`,
                () => void screen.refetch(),
              ),
            ),
          );
        }
      }

      out.push(h("h2", {}, "Runs"));
      if (data.runs.length === 0) {
        out.push(h("p", { class: "px-muted" }, "No runs."));
      } else {
        out.push(
          h(
            "table",
            { class: "px-table" },
            h(
              "thead",
              {},
              h(
                "tr",
                {},
                [
                  "Job",
                  "Run",
                  "Status",
                  "Tier",
                  "Session",
                  "Created",
                  "Ended",
                  "Result",
                  "",
                ].map((t) => h("th", { scope: "col" }, t)),
              ),
            ),
            h(
              "tbody",
              {},
              data.runs.map((/** @type {any} */ r) => {
                const result = h("td", {}, "—");
                return h(
                  "tr",
                  { "data-testid": "run-row" },
                  h("td", {}, jobLink(r.job)),
                  h("td", {}, r.run),
                  h("td", {}, r.status),
                  h("td", {}, r.tier),
                  h(
                    "td",
                    {},
                    r.session
                      ? h("span", { title: r.session }, shortId(r.session))
                      : "—",
                  ),
                  h("td", {}, when(r.created)),
                  h("td", {}, when(r.ended)),
                  result,
                  h(
                    "td",
                    {},
                    h(
                      "button",
                      {
                        type: "button",
                        onclick: () => void openRun(r, "brief", result),
                      },
                      "Brief",
                    ),
                    " ",
                    h(
                      "button",
                      {
                        type: "button",
                        onclick: () => void openRun(r, "report", result),
                      },
                      "Report",
                    ),
                  ),
                );
              }),
            ),
          ),
        );
      }
      return out;
    }

    async function load() {
      const job = filter.job ? { job: filter.job } : {};
      const [sessions, leases, runs, plugins, config] = await Promise.all([
        ctx.api.read("session.list", {
          ...job,
          ...(filter.live ? { state: ["live"] } : {}),
        }),
        ctx.api.read("session.list", { lease: true }),
        ctx.api.read("run.list", job),
        ctx.api.read("plugin.list").catch(() => null),
        ctx.api
          .read("config.show", { key: "delivery.overdue_after" })
          .catch(() => null),
      ]);
      const overdue = config?.result.values["delivery.overdue_after"]?.value;
      return {
        rev: Math.max(sessions.rev, leases.rev, runs.rev),
        result: {
          sessions: sessions.result.items,
          leases: leases.result.items,
          runs: runs.result.items,
          disabled: plugins ? disabledHosts(plugins.result.plugins) : [],
          overdueAfter: typeof overdue === "string" ? overdue : "15m",
        },
      };
    }

    const screen = ctx.screen({ container: body, load, render });
    void screen.refetch();
    return {
      refetch: () => void screen.refetch(),
      events(events) {
        if (events.some((e) => REFETCH_ON.some((p) => e.type.startsWith(p)))) {
          void screen.refetch();
        }
      },
    };
  },
};
