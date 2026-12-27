/**
 * The name users know a host by: what its plugin says in `describe`, else
 * one made from the plugin id (`host-claude-code` is "Claude Code").
 */
export function hostName(id: string, described?: { name?: unknown }): string {
  if (typeof described?.name === "string" && described.name !== "") {
    return described.name;
  }
  return id
    .replace(/^host-/, "")
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
