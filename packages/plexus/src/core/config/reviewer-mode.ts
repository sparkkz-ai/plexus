// Reviewer mode was removed. An older plexus.yaml or settings file may still
// hold its keys: the value `review` now means `ask`, and the other keys are
// ignored. `plexus doctor` warns about each.

export interface Leftover {
  path: string[];
  /** The value the key now has, or null when the key is ignored. */
  now: "ask" | null;
  message: string;
}

type Mapping = Record<string, unknown>;

const mapping = (v: unknown): Mapping =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Mapping)
    : {};

/** The leftover reviewer mode keys of a parsed plexus.yaml. */
export function reviewerLeftovers(plexus: unknown): Leftover[] {
  const out: Leftover[] = [];
  const add = (path: string[], now: Leftover["now"]) =>
    out.push({
      path,
      now,
      message: `${path.join(".")}: reviewer mode was removed; ${now ? "the value review now means ask" : "this key is ignored"}`,
    });
  const root = mapping(plexus);
  for (const [outlet, value] of Object.entries(mapping(root.send_policy))) {
    const policy = mapping(value);
    const at = ["send_policy", outlet];
    if (policy.mode === "review") add([...at, "mode"], "ask");
    for (const [action, mode] of Object.entries(mapping(policy.actions))) {
      if (mode === "review") add([...at, "actions", action], "ask");
    }
    if ("reviewer" in policy) add([...at, "reviewer"], null);
  }
  if ("reviewers" in root) add(["reviewers"], null);
  if ("reviewer" in mapping(root.agent_mcp)) {
    add(["agent_mcp", "reviewer"], null);
  }
  return out;
}

/** A copy of a parsed plexus.yaml with its leftover keys resolved. */
export function withoutReviewer<T>(plexus: T): T {
  const out = structuredClone(plexus);
  for (const { path, now } of reviewerLeftovers(plexus)) {
    let node = out as Mapping;
    for (const key of path.slice(0, -1)) node = node[key] as Mapping;
    const last = path[path.length - 1];
    if (now === null) delete node[last];
    else node[last] = now;
  }
  return out;
}
