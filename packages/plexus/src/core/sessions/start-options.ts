// A host's own choices for starting a session (`describe` start_options).
// The core knows none of them: it merges the values and passes them on, so a
// new option touches only the host's plugin.

import { CommandError } from "../registry/errors.js";

export type Values = Record<string, string>;

export interface StartOption {
  id: string;
  label: string;
  help?: string;
  choices: { id: string; label: string }[];
  default: string;
}

export interface ResolvedOption extends StartOption {
  value: string;
  from: "host" | "user" | "project";
}

/** `start_options` of plexus.yaml, by host name. */
export type SavedOptions = Record<
  string,
  { defaults?: Values; projects?: Record<string, Values> }
>;

const offers = (option: StartOption, value: string | undefined) =>
  value !== undefined && option.choices.some((c) => c.id === value);

/**
 * Each option with the value a session gets: the project's, else the user's,
 * else the host's. A saved value the host no longer offers is passed over.
 */
export function resolveStartOptions(
  options: StartOption[] | undefined,
  saved: SavedOptions | undefined,
  host: string,
  project?: string | null,
): ResolvedOption[] {
  const own = saved?.[host];
  const forProject = project ? own?.projects?.[project] : undefined;
  return (options ?? []).map((o) => {
    const p = forProject?.[o.id];
    if (p !== undefined && offers(o, p)) {
      return { ...o, value: p, from: "project" };
    }
    const u = own?.defaults?.[o.id];
    if (u !== undefined && offers(o, u))
      return { ...o, value: u, from: "user" };
    return { ...o, value: o.default, from: "host" };
  });
}

/** Refuses an option or value the host does not offer; null is allowed. */
export function checkStartOptions(
  options: StartOption[] | undefined,
  given: Record<string, string | null>,
) {
  for (const [id, value] of Object.entries(given)) {
    const option = options?.find((o) => o.id === id);
    if (!option) {
      throw new CommandError("invalid", `The host has no start option ${id}.`);
    }
    if (value !== null && !offers(option, value)) {
      throw new CommandError(
        "invalid",
        `${id} is one of ${option.choices.map((c) => c.id).join(", ")}, not ${value}.`,
      );
    }
  }
}

/** The values `spawn` gets: `given` over the resolved ones. */
export const startValues = (
  resolved: ResolvedOption[],
  given: Values = {},
) => ({
  ...Object.fromEntries(resolved.map((o) => [o.id, o.value])),
  ...given,
});
