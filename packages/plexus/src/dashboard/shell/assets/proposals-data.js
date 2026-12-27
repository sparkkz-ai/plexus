// Pure rules of the config proposals list and view (ux/proposals.md
// sections 1 and 2).

/**
 * @typedef {object} ProposalFile
 * @property {string} path
 * @property {"add" | "modify" | "delete"} change
 * @property {string | null} sha256 Null for a deleted file.
 * @property {string | null} base_sha256
 * @property {string} diff
 *
 * @typedef {object} Decision
 * @property {"user" | "policy"} by
 * @property {"dashboard" | "tray" | "auto"} via
 * @property {string} at
 * @property {string | null} note
 *
 * @typedef {object} Proposal
 * @property {string} id
 * @property {string} job
 * @property {string | null} run
 * @property {string} name
 * @property {"proposed" | "applied" | "rejected"} state
 * @property {string} reason
 * @property {"protected" | "custom"} tier
 * @property {ProposalFile[]} files
 * @property {string} sha256
 * @property {{ credential: string, session?: string }} proposed_by
 * @property {Decision | null} decision
 * @property {string | null} commit
 * @property {string} created
 * @property {string} updated
 *
 * @typedef {object} DiffRow
 * @property {"hunk" | "context" | "add" | "del"} kind
 * @property {number | null} no The new line number, or the old one for a
 *   removed line.
 * @property {string} marker
 * @property {string} text
 */

/** The text shown with the `auto` confirm and as the notice while `auto`. */
export const AUTO_TEXT =
  "Agents will add or change skills, role fragments, overlays, job types and ordinary settings without asking you. Send policy, plugins, packages, retention and dashboard colours always need your approval. Each change is a commit in the config folder that you can review and revert.";

export const EMPTY_PROPOSED =
  "No config proposals waiting. Agents propose changes to your configuration here.";

/** The fixed text of each protected file. */
export const PROTECTED_NOTES = Object.freeze(
  /** @type {Record<string, string>} */ ({
    "plexus.yaml":
      "Send policy, plugins, packages, approval or retention settings.",
    "custom/ui/tokens.css": "Dashboard colours used in this page.",
  }),
);

/** @param {string} path */
export const isProtected = (path) => Object.hasOwn(PROTECTED_NOTES, path);

/**
 * Proposed oldest first; Applied and Rejected newest first.
 * @template {Pick<Proposal, "created">} T
 * @param {T[]} items
 * @param {string} tab
 */
export function sortProposals(items, tab) {
  const dir = tab === "proposed" ? 1 : -1;
  return [...items].sort(
    (a, b) => dir * (Date.parse(a.created) - Date.parse(b.created)),
  );
}

/** @param {Pick<Proposal, "decision">} p */
const byAuto = (p) => p.decision?.via === "auto";

/** @param {Pick<Proposal, "tier" | "decision">} p */
export function tierBadge(p) {
  if (byAuto(p)) return "AUTO";
  return p.tier === "protected" ? "PROTECTED" : "CUSTOM";
}

/** @param {Pick<Proposal, "tier" | "decision" | "files">} p */
export function tierLine(p) {
  if (byAuto(p)) return "Applied by policy: custom proposals are set to auto";
  if (p.tier === "protected") {
    const paths = protectedFiles(p.files).map((f) => f.path);
    return `Always needs your approval: this proposal changes ${paths.join(" and ")}.`;
  }
  return "Needs your approval";
}

/**
 * @template {Pick<ProposalFile, "path">} T
 * @param {T[]} files
 */
export function protectedFiles(files) {
  return Object.keys(PROTECTED_NOTES).flatMap((path) =>
    files.filter((f) => f.path === path),
  );
}

/**
 * Protected files first, the rest in the server's order.
 * @template {Pick<ProposalFile, "path">} T
 * @param {T[]} files
 */
export function orderFiles(files) {
  return [
    ...protectedFiles(files),
    ...files.filter((f) => !isProtected(f.path)),
  ];
}

/**
 * The rows of a unified diff, without its `---` and `+++` file headers.
 * @param {string} diff
 * @returns {DiffRow[]}
 */
export function diffRows(diff) {
  /** @type {DiffRow[]} */
  const rows = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const lines = diff.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      // An empty side names the line before it.
      if (/^@@ -\d+,0 /.test(line)) oldNo++;
      if (/ \+\d+,0 @@/.test(line)) newNo++;
      rows.push({ kind: "hunk", no: null, marker: "", text: line });
      continue;
    }
    if (!inHunk) continue;
    const marker = line.slice(0, 1);
    const text = line.slice(1);
    if (marker === "+") {
      rows.push({ kind: "add", no: newNo++, marker, text });
    } else if (marker === "-") {
      rows.push({ kind: "del", no: oldNo++, marker, text });
    } else {
      rows.push({ kind: "context", no: newNo, marker: " ", text });
      oldNo++;
      newNo++;
    }
  }
  return rows;
}

/**
 * The proposed file in the agent's workspace, relative to the data folder.
 * @param {Pick<Proposal, "job" | "run" | "name">} p
 * @param {string} path
 */
export function proposedPath(p, path) {
  const folder =
    p.run === null
      ? `jobs/${p.job}/notes/proposals/${p.name}`
      : `jobs/${p.job}/runs/${p.run}/work/proposals/${p.name}`;
  return `${folder}/${path}`;
}

/**
 * What to show for a `conflict` on Apply.
 * @param {{ current?: string, paths?: string[] }} details
 */
export function conflictMessage(details) {
  if (details.paths?.length) {
    return {
      reload: false,
      text: `These files changed since the proposal: ${details.paths.join(", ")}. The agent must propose again.`,
    };
  }
  return {
    reload: true,
    text: "The proposal changed after you opened it. Review it again.",
  };
}

/** @param {string} commit */
export function gitCommands(commit) {
  return [`git show ${commit}`, `git revert ${commit}`];
}

/**
 * The proposed file as far as its diff shows it: the new side of each hunk.
 * `whole` is true for a new file, whose one hunk is the whole file; a
 * changed file's diff holds only the changed lines and three around each.
 * @param {string} diff
 * @returns {{ parts: string[], whole: boolean }}
 */
export function proposedText(diff) {
  /** @type {string[][]} */
  const parts = [];
  let whole = false;
  for (const r of diffRows(diff)) {
    if (r.kind === "hunk") {
      if (parts.length === 0) whole = /^@@ -0,0 /.test(r.text);
      parts.push([]);
    } else if (r.kind !== "del") {
      parts.at(-1)?.push(r.text);
    }
  }
  return {
    parts: parts.map((p) => p.join("\n")),
    whole: whole && parts.length === 1,
  };
}

/**
 * Front matter and body of a Markdown file; `front` is null without one.
 * @param {string} text
 */
export function splitFrontMatter(text) {
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  return m
    ? { front: m[1], body: text.slice(m[0].length) }
    : { front: null, body: text };
}

/**
 * The roles a fragment's front matter names, `roles: [a, b]` or a list.
 * @param {string | null} front
 * @returns {string[]}
 */
export function frontRoles(front) {
  if (!front) return [];
  const inline = /^roles:\s*\[([^\]]*)\]\s*$/m.exec(front);
  if (inline) {
    return inline[1]
      .split(",")
      .map((s) => s.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  const block = /^roles:\s*\n((?:[ \t]*-[^\n]*(?:\n|$))+)/m.exec(front);
  if (!block) return [];
  return block[1]
    .split("\n")
    .map((l) =>
      l
        .replace(/^[ \t]*-\s*/, "")
        .trim()
        .replace(/^["']|["']$/g, ""),
    )
    .filter(Boolean);
}

/**
 * What a config file is, in plain words, from its path (data spec, config
 * folder layout).
 * @param {string} path
 */
export function fileKind(path) {
  /** @type {[RegExp, (m: RegExpExecArray) => string][]} */
  const kinds = [
    [/^plexus\.yaml$/, () => "Main configuration (plexus.yaml)"],
    [/^config\/settings\.yaml$/, () => "Settings"],
    [/^config\/profile\.md$/, () => "Your profile"],
    [/^custom\/ui\/tokens\.css$/, () => "Dashboard colours"],
    [/^custom\/skills\/([^/]+)\/SKILL\.md$/, (m) => `Skill ${m[1]}`],
    [/^custom\/fragments\/([^/]+)\.md$/, (m) => `Role fragment ${m[1]}`],
    [
      /^custom\/overlays\/([^/]+?)s\/([^/]+)\.md$/,
      (m) => `Overlay of ${m[1]} ${m[2]}`,
    ],
    [/^custom\/job-types\/([^/]+)\.yaml$/, (m) => `Job type ${m[1]}`],
  ];
  for (const [re, name] of kinds) {
    const m = re.exec(path);
    if (m) return name(m);
  }
  return path;
}

/**
 * One plain line per file for the top of the proposal view: what the file
 * is, the roles a fragment applies to, and whether it is new or changed.
 * @param {Pick<ProposalFile, "path" | "change" | "diff">} f
 */
export function fileSummary(f) {
  const roles = /^custom\/fragments\//.test(f.path)
    ? frontRoles(splitFrontMatter(proposedText(f.diff).parts[0] ?? "").front)
    : [];
  const forRoles = roles.length
    ? `, for ${roles.length === 1 ? "role" : "roles"} ${roles.join(", ")}`
    : "";
  return `${fileKind(f.path)}${forRoles}: ${{ add: "new file", modify: "changed", delete: "deleted" }[f.change]}`;
}

/** Whether a file reads as Markdown in the Rendered tab. @param {string} path */
export const isMarkdown = (path) => /\.md$/i.test(path);
