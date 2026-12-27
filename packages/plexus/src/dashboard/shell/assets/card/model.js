// The card's pure helpers (ux/board.md section 3): the tile's rows, which
// package renderer applies to a kind, the popup's sections, and the zone of
// a file link. No DOM here, so unit tests run without a browser.

const MAX_CHIPS = 4;
const MAX_TEXT = 20000;
const LOG_ENTRIES = 10;
const ALWAYS = ["Where I am", "Next steps"];
const READ_ONLY = ["Sessions", "Log"];

/**
 * @typedef {object} TileRows
 * @property {string | null} attention Row 1.
 * @property {boolean} pending Row 1: `⧗ Pending`.
 * @property {string} title Row 2.
 * @property {string | null} text Row 3; null when there is none.
 * @property {string[]} chips Row 4: at most 4, then `+n`.
 * @property {string} id Row 5: the job id or a short id.
 * @property {string} age Row 5: the time since `updated`.
 * @property {"✓" | "✕" | "⊘" | null} mark Row 5: a done job's outcome.
 * @property {string | null} statusLine The job's `Status:` line, under the title.
 * @property {string | null} nextLine The job's `Next:` line, under the title.
 *
 * @typedef {object} PopupSection
 * @property {string} name
 * @property {string} text At most 20,000 characters; the Log's last 10 entries.
 * @property {boolean} cut The text was longer than the popup shows.
 * @property {"section" | "line" | "decide" | null} edit `section`: a text
 *   area (`job.setSection`); `line`: the one-line Card field; `decide`:
 *   + Add (`job.decide`); null: read-only.
 */

/**
 * "now", "5m", "3h" or "2d" since `iso`.
 * @param {string} iso
 * @param {number} nowMs
 */
export function ageShort(iso, nowMs) {
  const s = Math.max(0, Math.floor((nowMs - Date.parse(iso)) / 1000));
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/**
 * The text of each tile row (section 3.1).
 * @param {any} card A card model.
 * @param {number} nowMs
 * @returns {TileRows}
 */
export function tileRows(card, nowMs) {
  const id = String(card.id);
  const job = id.startsWith("job:");
  const kind = String(card.kind);
  const type = kind.startsWith("job:") ? kind.slice(4) : null;
  const refs = /** @type {any[]} */ (card.refs ?? []);
  const primary = refs.find((r) => r.role === "primary");
  const items = [
    card.project ? String(card.project) : null,
    type && type !== "task" ? type : null,
    primary ? String(primary.id) : null,
    ...refs.filter((r) => r !== primary).map((r) => String(r.id)),
  ].filter((x) => x !== null);
  const chips =
    items.length > MAX_CHIPS
      ? [...items.slice(0, MAX_CHIPS), `+${items.length - MAX_CHIPS}`]
      : items;
  // Status is the current-state line; the Card line shows only without it.
  const tile = card.status_line ? "" : String(card.tile ?? "");
  const text =
    tile ||
    (!card.status_line && card.status === "waiting" && card.waiting_on
      ? `Waiting on ${card.waiting_on}`
      : null);
  return {
    attention: card.attention ?? null,
    pending: card.pending === true,
    title: String(card.title ?? ""),
    statusLine: card.status_line ? String(card.status_line) : null,
    nextLine: card.next_line ? String(card.next_line) : null,
    text,
    chips,
    id: job ? id.slice(4) : id.slice(id.indexOf(":") + 1).slice(-8),
    age: card.updated ? ageShort(card.updated, nowMs) : "",
    mark:
      card.status === "done"
        ? card.outcome === "cancelled"
          ? "✕"
          : card.outcome === "completed"
            ? "✓"
            : card.outcome === "dismissed"
              ? "⊘"
              : null
        : null,
  };
}

/**
 * The renderer kind that applies to a card kind, or null. A bare `<type>`
 * means `job:<type>`; `x` also matches `x/<more>`; the most specific wins.
 * @param {string} cardKind
 * @param {string[]} kinds Registered renderer kinds.
 * @returns {string | null}
 */
export function matchRenderer(cardKind, kinds) {
  /** @type {string | null} */
  let best = null;
  let depth = -1;
  for (const kind of kinds) {
    const full = kind.includes(":") ? kind : `job:${kind}`;
    if (cardKind !== full && !cardKind.startsWith(`${full}/`)) continue;
    const d = full.split("/").length;
    if (d > depth) {
      best = kind;
      depth = d;
    }
  }
  return best;
}

/**
 * The popup's sections in the card's order (section 3.2), with the job's
 * sessions, when it has any, before the Log. Empty sections are left out,
 * except Where I am and Next steps.
 * @param {{ sections?: Record<string, string>, sessions?: unknown[] }} job
 * @returns {PopupSection[]}
 */
export function popupSections(job) {
  const sections = job.sections ?? {};
  const names = Object.keys(sections);
  for (const name of ALWAYS) if (!names.includes(name)) names.push(name);
  const listed = (job.sessions ?? []).length > 0;
  if (listed && !names.includes("Sessions")) {
    const log = names.indexOf("Log");
    names.splice(log === -1 ? names.length : log, 0, "Sessions");
  }
  /** @type {PopupSection[]} */
  const out = [];
  for (const name of names) {
    if (name === "Files") continue;
    let text = String(sections[name] ?? "").trim();
    const shown = ALWAYS.includes(name) || (name === "Sessions" && listed);
    if (!text && !shown) continue;
    if (name === "Log") {
      text = text
        .split("\n")
        .filter((l) => l.trim())
        .slice(-LOG_ENTRIES)
        .join("\n");
    }
    const cut = text.length > MAX_TEXT;
    out.push({
      name,
      text: cut ? text.slice(0, MAX_TEXT) : text,
      cut,
      edit: READ_ONLY.includes(name)
        ? null
        : name === "Card"
          ? "line"
          : name === "Decisions"
            ? "decide"
            : "section",
    });
  }
  return out;
}

/**
 * The sections of a project's popup (section 3.2.3): the Card line when it
 * has one, then Summary, Plan, Decisions and Log, each shown even when empty
 * except the Card line and the Log. The In flight list is drawn apart from
 * the card's `In flight` section.
 * @param {{ sections?: Record<string, string> }} job
 * @returns {PopupSection[]}
 */
export function projectSections(job) {
  const have = popupSections(job);
  /** @type {PopupSection[]} */
  const out = [];
  for (const name of ["Card", "Summary", "Plan", "Decisions", "Log"]) {
    const found = have.find((s) => s.name === name);
    if (found) out.push(found);
    else if (["Summary", "Plan", "Decisions"].includes(name)) {
      out.push({
        name,
        text: "",
        cut: false,
        edit: name === "Decisions" ? "decide" : "section",
      });
    }
  }
  return out;
}

const GLANCE_LINE = /^(?:[-*]\s+)?(Status|Next):[ \t]*(\S.*)$/;

/**
 * The popup's at-a-glance lines (section 3.2): the Card line and the first
 * `Status:` and `Next:` lines of the Summary, each null when missing.
 * @param {{ sections?: Record<string, string> }} job
 * @returns {{ card: string | null, status: string | null, next: string | null }}
 */
export function glanceLines(job) {
  const card = String(job.sections?.Card ?? "").trim();
  /** @type {Record<string, string>} */
  const found = {};
  for (const line of String(job.sections?.Summary ?? "").split("\n")) {
    const m = GLANCE_LINE.exec(line.trim());
    if (m && !(m[1] in found)) found[m[1]] = m[2].trim();
  }
  return {
    card: card ? card.split("\n")[0].trim() : null,
    status: found.Status ?? null,
    next: found.Next ?? null,
  };
}

/**
 * The Summary text without the `Status:` and `Next:` lines the at-a-glance
 * part already shows.
 * @param {string} text
 */
export function summaryRest(text) {
  /** @type {Set<string>} */
  const seen = new Set();
  return text
    .split("\n")
    .filter((line) => {
      const m = GLANCE_LINE.exec(line.trim());
      if (!m || seen.has(m[1])) return true;
      seen.add(m[1]);
      return false;
    })
    .join("\n")
    .trim();
}

/** Parts open by default; the rest start collapsed (section 3.2). */
export const OPEN_PARTS = ["Summary", "In flight"];

/**
 * Per job type, the parts drawn first (before Summary) and open by default
 * (section 3.2): a type whose main purpose is a file to open leads with
 * Files.
 * @type {Record<string, { lead: string[] }>}
 */
export const TYPE_PARTS = {
  review: { lead: ["Files"] },
};

/**
 * Whether a popup part is open: the user's choice for that part name (and
 * job type, for a type's lead parts) when there is one, else open for
 * Summary, In flight and the type's lead parts.
 * @param {string} name
 * @param {Record<string, unknown>} choices Part key to open (`px.card.parts`).
 * @param {string} [type] The job type.
 */
export function partOpen(name, choices, type = "") {
  const choice = choices[partKey(name, type)];
  if (typeof choice === "boolean") return choice;
  return (
    OPEN_PARTS.includes(name) || (TYPE_PARTS[type]?.lead ?? []).includes(name)
  );
}

/**
 * The key a part's open or closed choice is kept under: the part name, or
 * `<type>/<name>` for a part the type leads with, so closing Files on a
 * review does not close it elsewhere.
 * @param {string} name
 * @param {string} [type]
 */
export function partKey(name, type = "") {
  return (TYPE_PARTS[type]?.lead ?? []).includes(name)
    ? `${type}/${name}`
    : name;
}

/**
 * The order of a job popup's parts after the header and the at-a-glance
 * part (section 3.2): the type's lead parts (`TYPE_PARTS`), In flight and
 * Plan for a project, Summary, the card's other sections in its order, then
 * Links, Outbox, Runs, Notes, Reminders, Files and Charter. A project shows
 * no Where I am, Next steps or Sessions.
 * @param {{ type?: string, sections?: Record<string, string>, sessions?: unknown[] }} job
 * @returns {string[]}
 */
export function partOrder(job) {
  const project = job.type === "project";
  const lead = TYPE_PARTS[String(job.type)]?.lead ?? [];
  const sections = (project ? projectSections(job) : popupSections(job))
    .map((s) => s.name)
    .filter((n) => n !== "Card" && n !== "Summary" && n !== "Plan");
  const order = [
    ...(project ? ["In flight", "Plan"] : []),
    "Summary",
    ...sections,
    "Links",
    "Outbox",
    "Runs",
    "Notes",
    "Reminders",
    "Files",
    "Charter",
  ];
  return [...lead, ...order.filter((n) => !lead.includes(n))];
}

/**
 * The first `limit` items, or all of them with `all`; `hidden` counts the
 * rest.
 * @template T
 * @param {T[]} items
 * @param {number} limit
 * @param {boolean} all
 * @returns {{ shown: T[], hidden: number }}
 */
export function limited(items, limit, all) {
  return all || items.length <= limit
    ? { shown: items, hidden: 0 }
    : { shown: items.slice(0, limit), hidden: items.length - limit };
}

/**
 * The Files part's rows in display order (section 3.3): the job file, the
 * registered files and the notes first, then each run's report and brief,
 * the newest run first.
 * @template {{ kind: string, path: string }} F
 * @param {F[]} files From `relatedFiles`.
 * @returns {F[]}
 */
export function filesInOrder(files) {
  const rank = (/** @type {F} */ f) =>
    f.kind === "job"
      ? 0
      : f.kind === "registered"
        ? 1
        : f.kind === "note"
          ? 2
          : 3;
  const runOf = (/** @type {F} */ f) => /\/runs\/([^/]+)\//.exec(f.path)?.[1];
  const ofRuns = files.filter((f) => rank(f) === 3);
  // Every run has a brief, listed newest first; reports follow the same runs.
  const runs = [
    ...new Set([
      ...ofRuns.filter((f) => f.kind === "brief").map(runOf),
      ...ofRuns.map(runOf),
    ]),
  ];
  return [
    ...files.filter((f) => rank(f) < 3).sort((a, b) => rank(a) - rank(b)),
    ...runs.flatMap((run) => [
      ...ofRuns.filter((f) => runOf(f) === run && f.kind === "report"),
      ...ofRuns.filter((f) => runOf(f) === run && f.kind !== "report"),
    ]),
  ];
}

/**
 * The zone of a file (section 3.3): `config`, `server` or `workspace`;
 * null for run attachments, which have no link.
 * @param {string} path Relative to the folder, with `/`.
 * @param {"data" | "config"} [folder]
 * @returns {"config" | "server" | "workspace" | null}
 */
export function zoneOf(path, folder = "data") {
  if (folder === "config") return "config";
  const parts = path.split("/");
  if (parts[0] === "jobs") {
    if (parts[2] === "notes") return "workspace";
    if (parts[2] === "runs" && parts[4] === "work") return "workspace";
    if (parts[2] === "runs" && parts[4] === "attachments") return null;
  }
  return "server";
}

/**
 * A run's files: each `work` path with its link path, then each attachment
 * name without one.
 * @param {string} job
 * @param {{ run: string | number, work?: string[], attachments?: string[] }} run
 * @returns {{ name: string, path: string | null, zone: string | null }[]}
 */
export function runFiles(job, run) {
  const base = `jobs/${job}/runs/${run.run}`;
  return [
    ...(run.work ?? []).map((name) => {
      const path = `${base}/work/${name}`;
      return { name, path, zone: zoneOf(path) };
    }),
    ...(run.attachments ?? []).map((name) => ({
      name,
      path: null,
      zone: null,
    })),
  ];
}

/**
 * An ISO timestamp to the second, which is what the API accepts
 * (`toISOString` adds milliseconds).
 * @param {Date} date
 */
export function wholeSeconds(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Run states whose report file exists. */
const REPORTED = new Set(["done", "partial", "failed"]);

/**
 * Runs, the highest number first.
 * @template {{ run: string | number }} R
 * @param {R[]} runs
 * @returns {R[]}
 */
const byRunNumber = (runs) =>
  [...runs].sort((a, b) => Number(b.run) - Number(a.run));

/**
 * The page that shows a data-folder file in a browser tab, for `.md` and
 * `.txt` files; null for any other file.
 * @param {string} path Relative to the data folder.
 * @returns {string | null}
 */
export function viewUrl(path) {
  return /\.(md|txt)$/i.test(path)
    ? `/view?path=${encodeURIComponent(path)}`
    : null;
}

/**
 * The files of the card's Files section: lines `- <label>: <path>`, the path
 * relative to the job folder or, with a leading `/`, to the data folder.
 * @param {string} jobId
 * @param {string} body
 * @returns {{ label: string, path: string }[]}
 */
function registeredFiles(jobId, body) {
  /** @type {{ label: string, path: string }[]} */
  const out = [];
  for (const line of body.split("\n")) {
    const m = /^[-*]\s+(.+?): (\S.*)$/.exec(line.trim());
    if (!m) continue;
    const given = m[2].trim().replaceAll("\\", "/");
    const parts = (
      given.startsWith("/") ? given.slice(1) : `jobs/${jobId}/${given}`
    ).split("/");
    /** @type {string[]} */
    const kept = [];
    for (const p of parts) {
      if (p === "..") kept.pop();
      else if (p !== "." && p !== "") kept.push(p);
    }
    out.push({ label: m[1], path: kept.join("/") });
  }
  return out;
}

/**
 * The files that belong to a job (section 3.3): its `job.md`, each run's
 * report and brief, its notes, then the files registered with `job.addFile`.
 * A registered file that is also found by itself keeps its label.
 * @param {{ id: string, type?: string, runs?: { run: string | number, status: string }[], notes?: string[], sections?: Record<string, string> }} job
 * @returns {{ label: string, path: string, kind: "job" | "report" | "brief" | "note" | "registered", view: boolean }[]}
 */
export function relatedFiles(job) {
  const base = `jobs/${job.id}`;
  const review = job.type === "review";
  const runs = byRunNumber(job.runs ?? []);
  const reported = runs.filter((r) => REPORTED.has(r.status));
  /** @type {{ label: string, path: string, kind: "job" | "report" | "brief" | "note" | "registered" }[]} */
  const found = [
    { label: "Job file", path: `${base}/job.md`, kind: "job" },
    ...reported.map((r) => ({
      label: review
        ? reported.length === 1
          ? "Review report"
          : `Review report, run ${r.run}`
        : `Run ${r.run} report`,
      path: `${base}/runs/${r.run}/report.md`,
      kind: /** @type {const} */ ("report"),
    })),
    ...runs.map((r) => ({
      label: `Run ${r.run} brief`,
      path: `${base}/runs/${r.run}/brief.md`,
      kind: /** @type {const} */ ("brief"),
    })),
    ...(job.notes ?? []).map((name) => ({
      label: `Note: ${name}`,
      path: `${base}/notes/${name}`,
      kind: /** @type {const} */ ("note"),
    })),
  ];
  for (const f of registeredFiles(job.id, job.sections?.Files ?? "")) {
    const at = found.findIndex((x) => x.path === f.path);
    if (at === -1) found.push({ ...f, kind: "registered" });
    else found[at] = { ...found[at], label: f.label };
  }
  return found.map((f) => ({ ...f, view: viewUrl(f.path) !== null }));
}

/**
 * The newest run report of a job, for the Review button: its path, or null.
 * @param {{ id: string, runs?: { run: string | number, status: string }[] }} job
 * @returns {string | null}
 */
export function latestReportPath(job) {
  const reported = byRunNumber(job.runs ?? []).filter((r) =>
    REPORTED.has(r.status),
  );
  const last = reported[0];
  return last ? `jobs/${job.id}/runs/${last.run}/report.md` : null;
}
