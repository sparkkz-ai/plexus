/**
 * @typedef {import("../layers/index.js").Layer} Layer
 *
 * @typedef {object} PlexusSelection The `plexus.yaml` keys that choose layers.
 * @property {string} host
 * @property {string} runtime
 * @property {string[]} plugins
 * @property {(string | { id: string, source?: string, version?: string })[]} [packages]
 */

/**
 * Orders the active layers for the resolver, lowest first (layers.md 1;
 * instructions README 2.2): the core; first-party packages in `plugins:`
 * order, a host or runtime package only while `host:` or `runtime:` selects
 * its plugin (plugin README 2.6); installed packages in `packages:` order;
 * the user layer. A first-party package's id is its plugin's id.
 * @param {{ core: Layer, firstParty?: Layer[], installed?: Layer[], user?: Layer, plexus: PlexusSelection }} input
 * @returns {Layer[]}
 */
export function selectLayers({
  core,
  firstParty = [],
  installed = [],
  user,
  plexus,
}) {
  /** @type {Layer[]} */
  const out = [core];
  const bundled = new Map(firstParty.map((l) => [l.id, l]));
  for (const id of plexus.plugins) {
    const layer = bundled.get(id);
    if (!layer || out.includes(layer)) continue;
    if (id.startsWith("host-") && id !== `host-${plexus.host}`) continue;
    if (id.startsWith("runtime-") && id !== `runtime-${plexus.runtime}`) {
      continue;
    }
    out.push(layer);
  }
  const loaded = new Map(installed.map((l) => [l.id, l]));
  for (const entry of plexus.packages ?? []) {
    const layer = loaded.get(typeof entry === "string" ? entry : entry.id);
    if (layer && !out.includes(layer)) out.push(layer);
  }
  if (user) out.push(user);
  return out;
}
