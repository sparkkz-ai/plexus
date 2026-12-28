// What a config change does, in plain sentences, and whether it loosens a
// safety setting. The approval screen and Settings > Config files show it
// above the diff.

import YAML from "yaml";
import {
  applyPlexusDefaults,
  sendModeFor,
  sendPolicyFor,
} from "../config/index.js";
import { readThemes, THEMES_FILE } from "../themes/index.ts";

export type Effect = {
  text: string;
  /** Agents can do more without the user after the change. */
  loosens: boolean;
};

export type TextChange = {
  path: string;
  before: string | null;
  after: string | null;
};

type Tree = Record<string, any>;

/** From the strictest to the loosest. */
const MODES = ["deny", "ask", "auto", "direct"];
const MODE_TEXT: Record<string, string> = {
  deny: "refused",
  ask: "sent only after you approve them",
  auto: "sent without asking you",
  direct: "done by agents themselves, without asking you",
};
const NAMES: Record<string, string> = {
  github: "GitHub",
  jira: "Jira",
  confluence: "Confluence",
  slack: "Slack",
  worker: "Workers",
  orchestrator: "The orchestrator",
  job_orchestrator: "Job orchestrators",
};
const LONG = 60;

const named = (id: string) => NAMES[id] ?? id;
const same = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const isTree = (v: unknown): v is Tree =>
  v !== null && typeof v === "object" && !Array.isArray(v);
const union = (a: Tree = {}, b: Tree = {}) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();

function parse(text: string | null): Tree {
  try {
    const value = text === null ? null : YAML.parse(text, { version: "1.2" });
    return isTree(value) ? value : {};
  } catch {
    return {};
  }
}

function shown(value: unknown): string {
  if (value === undefined) return "not set";
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return text.length > LONG ? `${text.slice(0, LONG)}…` : text;
}

function modeEffects(before: Tree, after: Tree): Effect[] {
  const out: Effect[] = [];
  const say = (who: string, mode: string, was: string): Effect => ({
    text: `${who} will be ${MODE_TEXT[mode]} (now: ${MODE_TEXT[was]}).`,
    loosens: MODES.indexOf(mode) > MODES.indexOf(was),
  });
  for (const outlet of union(before.send_policy, after.send_policy)) {
    const a = sendPolicyFor(before, outlet) as Tree;
    const b = sendPolicyFor(after, outlet) as Tree;
    if (a.mode !== b.mode) {
      out.push(
        say(
          `${named(outlet)} actions with no rule of their own`,
          b.mode,
          a.mode,
        ),
      );
    }
    for (const action of union(a.actions, b.actions)) {
      const was = sendModeFor(before, outlet, action, null);
      const now = sendModeFor(after, outlet, action, null);
      if (was !== now) {
        out.push(say(`${named(outlet)} ${action} actions`, now, was));
      }
    }
    for (const project of union(a.projects, b.projects)) {
      const actions = union(
        a.projects?.[project]?.actions,
        b.projects?.[project]?.actions,
      );
      for (const action of actions) {
        const was = sendModeFor(before, outlet, action, project);
        const now = sendModeFor(after, outlet, action, project);
        if (was !== now) {
          out.push(
            say(`${named(outlet)} ${action} actions for ${project}`, now, was),
          );
        }
      }
    }
    if (a.chat_approval !== b.chat_approval) {
      out.push({
        text: `${named(outlet)} actions ${b.chat_approval ? "can" : "can no longer"} be approved from chat.`,
        loosens: b.chat_approval === true,
      });
    }
    const rules = (p: Tree) =>
      Object.fromEntries(
        (p.auto_when ?? []).map((r: Tree) => [r.name, r]),
      ) as Tree;
    const [ra, rb] = [rules(a), rules(b)];
    for (const name of union(ra, rb)) {
      if (same(ra[name], rb[name])) continue;
      const action = (rb[name] ?? ra[name]).action;
      out.push(
        rb[name]
          ? {
              text: `${named(outlet)} ${action} actions that match the rule "${name}" will be sent without asking you${ra[name] ? " (the rule changes)" : ""}.`,
              loosens: true,
            }
          : {
              text: `The rule "${name}" no longer sends ${named(outlet)} ${action} actions without asking you.`,
              loosens: false,
            },
      );
    }
  }
  return out;
}

function mcpEffects(before: Tree, after: Tree): Effect[] {
  const out: Effect[] = [];
  for (const role of union(before.agent_mcp, after.agent_mcp)) {
    const a = before.agent_mcp?.[role] ?? {};
    const b = after.agent_mcp?.[role] ?? {};
    for (const server of union(a, b)) {
      if (same(a[server], b[server])) continue;
      const now = b[server];
      out.push(
        now
          ? {
              text: `${named(role)} can use the ${server} MCP server ${now.access === "write" ? "with full access, including changes" : "to read"}${a[server] ? " (its rules change)" : ""}.`,
              loosens: true,
            }
          : {
              text: `${named(role)} can no longer use the ${server} MCP server.`,
              loosens: false,
            },
      );
    }
  }
  return out;
}

function plexusEffects(beforeRaw: Tree, afterRaw: Tree): Effect[] {
  const before = applyPlexusDefaults(beforeRaw) as Tree;
  const after = applyPlexusDefaults(afterRaw) as Tree;
  const out = [...modeEffects(before, after), ...mcpEffects(before, after)];
  if (before.proposals.custom !== after.proposals.custom) {
    const auto = after.proposals.custom === "auto";
    out.push({
      text: auto
        ? "Agents can change skills, fragments and ordinary settings without asking you."
        : "Agents must ask before they change skills, fragments and ordinary settings.",
      loosens: auto,
    });
  }
  const list = (
    key: string,
    noun: string,
    id: (v: any) => string,
    [added, removed]: [string, string],
  ) => {
    const a = new Set((before[key] ?? []).map(id) as string[]);
    const b = new Set((after[key] ?? []).map(id) as string[]);
    for (const x of b) {
      if (!a.has(x))
        out.push({ text: `The ${noun} ${x} is ${added}.`, loosens: true });
    }
    for (const x of a) {
      if (!b.has(x))
        out.push({ text: `The ${noun} ${x} is ${removed}.`, loosens: false });
    }
  };
  list("plugins", "plugin", String, ["turned on", "turned off"]);
  list(
    "packages",
    "package",
    (p) => (typeof p === "string" ? p : `${p.id} (${p.source})`),
    ["installed", "removed"],
  );
  const covered = [
    "send_policy",
    "agent_mcp",
    "proposals",
    "plugins",
    "packages",
  ];
  out.push(...valueEffects(before, after, covered));
  return out;
}

/** One sentence per changed value, by its dotted key. */
function valueEffects(
  before: Tree,
  after: Tree,
  skip: string[] = [],
): Effect[] {
  const out: Effect[] = [];
  const visit = (a: Tree, b: Tree, prefix: string) => {
    for (const key of union(a, b)) {
      const at = prefix === "" ? key : `${prefix}.${key}`;
      if (skip.includes(at) || same(a[key], b[key])) continue;
      if (isTree(a[key] ?? {}) && isTree(b[key] ?? {})) {
        visit(a[key] ?? {}, b[key] ?? {}, at);
        continue;
      }
      out.push({
        text: `${at} changes from ${shown(a[key])} to ${shown(b[key])}.`,
        // The one ordinary setting that opens a safety limit.
        loosens: key === "allow_default_branch_push" && b[key] === true,
      });
    }
  };
  visit(before, after, "");
  return out;
}

/** What a file is, in the user's words. */
function fileName(path: string): string {
  const kinds: [RegExp, (m: RegExpExecArray) => string][] = [
    [/^config\/profile\.md$/, () => "your profile"],
    [/^custom\/themes\.yaml$/, () => "your themes"],
    [/^custom\/skills\/([^/]+)\/SKILL\.md$/, (m) => `the skill ${m[1]}`],
    [/^custom\/skills\/([^/]+)\/(.+)$/, (m) => `${m[2]} of the skill ${m[1]}`],
    [/^custom\/fragments\/([^/]+)\.md$/, (m) => `the instructions ${m[1]}`],
    [
      /^custom\/roles\/([^/]+)\.md$/,
      (m) => `your version of the ${m[1].replace("_", " ")} instructions`,
    ],
    [/^custom\/job-types\/([^/]+)\.yaml$/, (m) => `the job type ${m[1]}`],
  ];
  for (const [re, name] of kinds) {
    const m = re.exec(path);
    if (m) return name(m);
  }
  return path;
}

/** The effects of a set of file changes, the loosening ones first. */
export function configEffects(changes: TextChange[]): Effect[] {
  const out: Effect[] = [];
  for (const { path, before, after } of changes) {
    if (before === after) continue;
    if (path === "plexus.yaml") {
      out.push(...plexusEffects(parse(before), parse(after)));
    } else if (path === "config/settings.yaml") {
      out.push(...valueEffects(parse(before), parse(after)));
    } else {
      const verb =
        after === null ? "Deletes" : before === null ? "Adds" : "Changes";
      out.push({ text: `${verb} ${fileName(path)}.`, loosens: false });
      if (path === THEMES_FILE && after !== null) {
        for (const text of readThemes(after).problems) {
          out.push({ text: `Check: ${text}`, loosens: false });
        }
      }
    }
  }
  return [...out.filter((e) => e.loosens), ...out.filter((e) => !e.loosens)];
}
