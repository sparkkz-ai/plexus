// An account's token taken from the GitHub CLI's stored sign-in. The browser
// sign-in behind it goes through whatever identity provider the organisation
// uses, so Plexus needs to know nothing about the provider.
import type { Ctx } from "./plugin.js";

/** How long a read, or a failed read, is used before `gh` is asked again. */
const HOLD_MS = 60 * 1000;
// gh waits up to 60 s for a locked keyring, longer than a plugin call may take.
const READ_TIMEOUT_MS = 10 * 1000;

export type SignIn = { token: string } | { problem: string };

export interface GhSignIn {
  host: string;
  /**
   * The token, or why there is none. `refused` is a token GitHub answered 401
   * to: gh is asked again unless a different token is already held.
   */
  get(ctx: Ctx, refused?: string): Promise<SignIn>;
}

/** The host name `gh` knows an API address by. */
export function ghHost(api: string): string {
  const { host } = new URL(api);
  if (host === "api.github.com") return "github.com";
  return /^api\.(.+\.ghe\.com)$/.exec(host)?.[1] ?? host;
}

export function createGhSignIn({
  me,
  host,
  now,
}: {
  me: string;
  host: string;
  now: () => number;
}): GhSignIn {
  let held: { at: number; result: SignIn } | null = null;
  let pending: Promise<SignIn> | null = null;
  /** The last token gh gave again after GitHub had refused it. */
  let rejected: string | null = null;

  async function read(ctx: Ctx): Promise<SignIn> {
    // With --user, gh ignores GH_TOKEN and which login is active.
    const argv = ["gh", "auth", "token", "--hostname", host, "--user", me];
    const r = await ctx.exec(argv, {
      secretOutput: `gh:${me}`,
      timeoutMs: READ_TIMEOUT_MS,
    });
    const token = r.stdout.trim();
    if (r.exit === 0 && /^\S+$/.test(token)) return { token };
    if (r.timedOut) {
      return {
        problem: `gh did not answer in ${READ_TIMEOUT_MS / 1000} s; unlock the system keyring`,
      };
    }
    if (/ENOENT/.test(r.stderr)) {
      return {
        problem:
          "the gh command was not found on the server's PATH; install GitHub CLI, then run plexus restart",
      };
    }
    if (/unknown flag: --user/.test(r.stderr)) {
      return { problem: "gh is too old; update it to 2.40 or later" };
    }
    if (/no oauth token/i.test(r.stderr)) {
      return {
        problem: `gh has no sign-in for ${me} on ${host}; run gh auth login --hostname ${host}, and check me against gh auth status`,
      };
    }
    return {
      problem: `gh auth token failed (exit ${r.exit}); run gh auth status`,
    };
  }

  return {
    host,
    async get(ctx, refused) {
      if (pending) return pending;
      if (held && now() - held.at < HOLD_MS) {
        const { result } = held;
        const ask =
          refused !== undefined &&
          "token" in result &&
          result.token === refused &&
          rejected !== refused;
        if (!ask) return result;
      }
      pending = read(ctx).catch(() => ({ problem: "gh could not be run" }));
      try {
        const result = await pending;
        held = { at: now(), result };
        if ("token" in result && result.token === refused) rejected = refused;
        return result;
      } finally {
        pending = null;
      }
    },
  };
}
