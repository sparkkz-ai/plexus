import { sha256Hex } from "../jcs/index.js";
import {
  LayerError,
  normaliseHeading,
  parseResource,
} from "../layers/index.js";
import { normaliseLineEndings, splitFrontMatter } from "../layers/sections.js";

/**
 * @typedef {import("../layers/index.js").Layer} Layer
 * @typedef {import("../layers/index.js").Resolution} Resolution
 * @typedef {import("../layers/index.js").Resource} Resource
 *
 * @typedef {object} AssembleInput
 * @property {Resolution} resolution The resolver's output for the active layers (selectLayers).
 * @property {Layer} core The core layer given to the resolver; its texts are the L5 reference.
 * @property {string} role
 * @property {{ outlet: string, name: string, commands: string[] }[]} [direct]
 *   What working roles do without the outbox; omitted, no section says so.
 * @property {string | null} [profile] Text of `config/profile.md`; omitted when absent or blank.
 * @property {{ type: string, text: string } | null} [playbook] With a job: the job type's playbook.
 * @property {string | null} [jobType] The session's job type; null or omitted without a job.
 *   A fragment with `job_types` loads only when this is one of them.
 * @property {string | null} [mode] The session's run mode (`standard`, `interactive`,
 *   `yolo`); null or omitted without a run. A fragment with `modes` loads only
 *   when this is one of them.
 * @property {{ instructions: string, current_state: string } | null} [charter] With a job, for `job_orchestrator` only.
 * @property {FooterValues} footer The role's footer field values, rendered
 *   by footerLines.
 * @property {string | null} [environment] For a worker of a yolo run: the
 *   text of the `yolo.md` template, which replaces the Rules, the role text
 *   and every fragment except `core/commands` (instructions README 2.2).
 *
 * @typedef {Record<string, string | number>} FooterValues Footer values keyed
 *   by label (behaviour roles.md).
 *
 * @typedef {object} AssembledRole
 * @property {string} role
 * @property {string} text
 * @property {string} sha256 SHA-256 of the UTF-8 text.
 */

const RULES = "core/rules";
const RULES_STEM = "rules";
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** Footer labels per role, in table order (behaviour roles.md). */
const FOOTER_LABELS = new Map([
  ["orchestrator", ["Session", "Lease", "Unread mail"]],
  [
    "job_orchestrator",
    ["Session", "Job", "Charter", "Tasks", "Project background", "Unread mail"],
  ],
  [
    "worker",
    [
      "Session",
      "Job",
      "Run",
      "Brief",
      "Report",
      "Work",
      "Project background",
      "Mode",
    ],
  ],
  ["poll", ["Session", "Source", "Cursor"]],
]);

/**
 * Labels that are left out when the value is absent: a worker's `Mode` shows
 * only for a non-standard run, and a job orchestrator's `Tasks` only for a
 * project; `Project background` shows only when the project has the file
 * (behaviour roles.md).
 */
const OPTIONAL_LABELS = new Set(["Mode", "Tasks", "Project background"]);

/** The fragment a yolo worker keeps (instructions README 2.2). */
const COMMANDS = "core/commands";

/**
 * The footer: one `<Label>: <value>` line per field, in table order
 * (behaviour roles.md). Throws on a missing, unknown or multi-line value.
 * @param {string} role
 * @param {FooterValues} values
 * @returns {string[]}
 */
export function footerLines(role, values) {
  const labels = FOOTER_LABELS.get(role);
  if (!labels) throw new TypeError(`role ${role} has no footer`);
  const extra = Object.keys(values).find((k) => !labels.includes(k));
  if (extra)
    throw new TypeError(`footer of role ${role} has no field ${extra}`);
  return labels.flatMap((label) => {
    const value = values[label];
    if (OPTIONAL_LABELS.has(label) && (value === undefined || value === null))
      return [];
    if (value === undefined || value === null) {
      throw new TypeError(`footer field ${label} of role ${role} is missing`);
    }
    if (/[\r\n]/.test(String(value))) {
      throw new TypeError(`footer field ${label} must be one line`);
    }
    return [`${label}: ${value}`];
  });
}

/**
 * A part's text: LF endings, front matter removed, leading blank lines and
 * trailing white space trimmed.
 * @param {string} text
 */
function body(text) {
  return splitFrontMatter(normaliseLineEndings(text))
    .rest.replace(/^(?:[ \t]*\n)+/, "")
    .replace(/\s+$/, "");
}

/**
 * Closes a fenced code block left open at the end of the text, so that it
 * cannot absorb the next part (layers.md 2.1 section model).
 * @param {string} text
 */
function closeFence(text) {
  /** @type {{ char: string, len: number } | null} */
  let fence = null;
  for (const line of text.split("\n")) {
    if (fence) {
      const m = FENCE_CLOSE.exec(line);
      if (m && m[1][0] === fence.char && m[1].length >= fence.len) fence = null;
    } else {
      const f = FENCE_OPEN.exec(line);
      if (f) fence = { char: f[1][0], len: f[1].length };
    }
  }
  return fence ? `${text}\n${fence.char.repeat(fence.len)}` : text;
}

/**
 * @param {string} heading
 * @param {string} text
 */
function headed(heading, text) {
  return text === "" ? heading : `${heading}\n\n${text}`;
}

/**
 * @param {string} message
 * @param {string} [path]
 */
const refuse = (message, path) => new LayerError(message, "L5", path);

/**
 * The "Direct work" section, from the same rules as the permission files.
 * @param {{ outlet: string, name: string, commands: string[] }[]} direct
 */
function directText(direct) {
  const lines =
    direct.length === 0
      ? "None: every outward action goes through the outbox."
      : [
          "Do these yourself, without the outbox and without asking:",
          "",
          ...direct.map(
            (d) =>
              `- ${d.outlet} ${d.name}: ${d.commands.map((c) => `\`${c}\``).join(", ")}`,
          ),
          "",
          "Use them only for the branch and pull request of your own job. Never push to the default branch, never force a push and never delete a remote branch.",
        ].join("\n");
  return headed("## Direct work", lines);
}

/**
 * Builds one role's instruction text in the order of instructions README
 * 2.2, refusing it when a protected section differs from the core (L5). With
 * `environment` (a worker of a yolo run), the text is the environment, the
 * `core/commands` fragment, the profile and the footer.
 * @param {AssembleInput} input
 * @returns {AssembledRole}
 */
export function assembleRole({
  resolution,
  core,
  role,
  direct,
  profile,
  playbook,
  jobType,
  mode,
  charter,
  footer,
  environment,
}) {
  if (environment != null) {
    return assembleYolo({
      resolution,
      core,
      role,
      profile,
      footer,
      environment,
    });
  }
  if (Array.isArray(footer)) {
    throw new TypeError("footer takes field values, not rendered lines");
  }
  const protectedHeadings = new Set(
    (core.protected ?? []).map((e) => normaliseHeading(e.heading)),
  );

  const coreRules = core.fragments?.find((f) => f.stem === RULES_STEM);
  const rules = resolution.fragments.find((f) => f.name === RULES);
  if (!coreRules || !rules) {
    throw refuse(`fragment ${RULES} is missing; role ${role} has no Rules`);
  }
  if (rules.error) throw refuse(rules.error.message, rules.path);
  // IT1, L6: the Rules are the whole core fragment, unchanged.
  const rulesText = body(rules.text);
  if (rulesText !== body(coreRules.text)) {
    throw refuse(
      `protected section Rules of fragment:${RULES} differs from the core`,
      rules.path,
    );
  }

  const roleResource = resolution.roles.get(role);
  if (!roleResource) {
    throw new LayerError(`role ${role} not found`, "layers.md 1");
  }

  /** @type {Resource[]} */
  const fragments = resolution.fragments.filter(
    (f) =>
      f.name !== RULES &&
      (f.roles ?? []).includes(role) &&
      (f.job_types == null ||
        (jobType != null && f.job_types.includes(jobType))) &&
      (f.modes == null || (mode != null && f.modes.includes(mode))),
  );

  /** @type {string[]} */
  const parts = [rulesText];
  if (direct && role !== "poll") parts.push(directText(direct));
  for (const r of [roleResource, ...fragments]) {
    if (r.error) throw refuse(r.error.message, r.path);
    const text = closeFence(body(r.text));
    // L4, checked again on the text as it is assembled.
    const bad = parseResource(text).sections.find((s) =>
      protectedHeadings.has(normaliseHeading(s.heading)),
    );
    if (bad) {
      throw new LayerError(
        `${r.kind} ${r.name} contains a section under protected heading ${bad.heading}`,
        "L4",
        r.path,
      );
    }
    parts.push(text);
  }

  const profileText = profile == null ? "" : closeFence(body(profile));
  if (profileText !== "") parts.push(headed("## Profile", profileText));

  if (playbook) {
    parts.push(
      headed(`## Playbook: ${playbook.type}`, closeFence(body(playbook.text))),
    );
  }
  if (charter && role === "job_orchestrator") {
    parts.push(
      [
        "## Charter",
        headed("### Instructions", closeFence(body(charter.instructions))),
        headed("### Current state", closeFence(body(charter.current_state))),
      ].join("\n\n"),
    );
  }

  return finish(role, parts, footer, true);
}

/**
 * The yolo worker's text: the environment, `core/commands`, the profile and
 * the footer. It has no Rules and no other fragment: they bind sessions whose
 * outward actions go through the outbox, and a yolo session's do not.
 * @param {Required<Pick<AssembleInput, "resolution" | "core" | "role" | "footer">> & { profile?: string | null, environment: string }} input
 * @returns {AssembledRole}
 */
function assembleYolo({
  resolution,
  core,
  role,
  profile,
  footer,
  environment,
}) {
  if (role !== "worker") {
    throw new TypeError("only a worker has the yolo environment text");
  }
  const protectedHeadings = new Set(
    (core.protected ?? []).map((e) => normaliseHeading(e.heading)),
  );
  const parts = [closeFence(body(environment))];
  const commands = resolution.fragments.find((f) => f.name === COMMANDS);
  if (commands && (commands.roles ?? []).includes(role)) {
    if (commands.error) throw refuse(commands.error.message, commands.path);
    parts.push(closeFence(body(commands.text)));
  }
  for (const text of parts) {
    const bad = parseResource(text).sections.find((s) =>
      protectedHeadings.has(normaliseHeading(s.heading)),
    );
    if (bad) {
      throw new LayerError(
        `the yolo text contains a section under protected heading ${bad.heading}`,
        "L4",
      );
    }
  }
  const profileText = profile == null ? "" : closeFence(body(profile));
  if (profileText !== "") parts.push(headed("## Profile", profileText));
  return finish(role, parts, footer, false);
}

/**
 * Adds the footer and checks that each part's sections, and only those, are
 * the sections of the whole.
 * @param {string} role
 * @param {string[]} parts
 * @param {FooterValues} footer
 * @param {boolean} rulesFirst
 * @returns {AssembledRole}
 */
function finish(role, parts, footer, rulesFirst) {
  if (Array.isArray(footer)) {
    throw new TypeError("footer takes field values, not rendered lines");
  }
  const lines = footerLines(role, footer);
  parts.push(headed("## Session", lines.join("\n").replace(/\s+$/, "")));

  const text = `${parts.join("\n\n")}\n`;

  // Each part's sections, and only those, are the sections of the whole.
  const expected = parts.flatMap((p) =>
    parseResource(p).sections.map((s) => s.heading),
  );
  const actual = parseResource(text).sections.map((s) => s.heading);
  if (
    (rulesFirst && actual[0] !== "Rules") ||
    actual.length !== expected.length ||
    actual.some((h, i) => h !== expected[i])
  ) {
    throw refuse(`assembled text of role ${role} does not keep its parts`);
  }

  return { role, text, sha256: sha256Hex(Buffer.from(text, "utf8")) };
}
