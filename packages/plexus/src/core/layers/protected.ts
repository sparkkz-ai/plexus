// The error the layer code throws, and the rules for protected sections (the
// `protected` list of the core manifest): a file that replaces a skill or role
// keeps them exactly as they are, and may not add one.

import { normaliseHeading, parseResource } from "./sections.js";

export type ProtectedEntry = {
  kind: string;
  /** Resource name, or "*" for every resource of the kind. */
  name: string;
  heading: string;
};

/** Error with API code `invalid`; `rule` names the rule broken. */
export class LayerError extends Error {
  code = "invalid";
  rule: string;
  path: string | null;

  constructor(message: string, rule: string, path?: string) {
    super(message);
    this.name = "LayerError";
    this.rule = rule;
    this.path = path ?? null;
  }
}

/**
 * The sections of `text` by normalised heading, each as its heading line and
 * its body without surrounding blank lines. A section inside an HTML comment
 * is marked, so it never equals one that is not.
 */
function sectionsByHeading(text: string): Map<string, string[]> {
  const { preamble, sections } = parseResource(text);
  const out = new Map<string, string[]>();
  let above = preamble;
  for (const s of sections) {
    const hidden = above.lastIndexOf("<!--") > above.lastIndexOf("-->");
    const body = s.content.replace(/^(?:[ \t]*\n)+/, "").trimEnd();
    const key = normaliseHeading(s.heading);
    out.set(key, [
      ...(out.get(key) ?? []),
      `${hidden ? "<!--" : ""}${s.line.trimEnd()}\n${body}`,
    ]);
    above += s.line + s.content;
  }
  return out;
}

/**
 * Why `text` may not replace `lower`, or null when it may. L3: a protected
 * section of `lower` is missing, changed or repeated. L4: `text` adds a
 * section under a heading that is protected in any resource.
 */
export function protectedProblem(
  entries: ProtectedEntry[],
  lower: { kind: string; name: string; text: string },
  text: string,
): { rule: "L3" | "L4"; message: string } | null {
  const before = sectionsByHeading(lower.text);
  const after = sectionsByHeading(text);
  for (const entry of entries) {
    const key = normaliseHeading(entry.heading);
    const was = before.get(key) ?? [];
    const now = after.get(key) ?? [];
    if (now.length > was.length) {
      return {
        rule: "L4",
        message: `it adds a section "${entry.heading}", a protected heading`,
      };
    }
    const own =
      entry.kind === lower.kind &&
      (entry.name === "*" || entry.name === lower.name);
    if (own && was.some((s, i) => s !== now[i])) {
      return {
        rule: "L3",
        message: `the section "${entry.heading}" must stay exactly as it is in the built-in version`,
      };
    }
  }
  return null;
}
