// The start-up steps, and the failure that names one of them.

export type Step =
  | "locking"
  | "migrating"
  | "opening_store"
  | "recovering"
  | "starting_plugins"
  | "listening"
  | "running";

/** Doctor check named by a failure at each start-up step; `server` otherwise. */
export const DOCTOR_CHECKS: Partial<Record<Step, string>> = Object.freeze({
  locking: "lock",
  migrating: "format_version",
  opening_store: "store",
  listening: "port",
});

export const errorText = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

/** A start-up failure: one line naming the step and the doctor check. */
export class StartupError extends Error {
  step: Step;
  check: string;
  reason: string;
  /** Of the server already running. */
  url?: string;

  /**
   * `cause` is the error the step threw; a migration refusal carries its
   * `code` and `details` there.
   */
  constructor(
    step: Step,
    reason: string,
    extra: { url?: string; cause?: unknown } = {},
  ) {
    const check = DOCTOR_CHECKS[step] ?? "server";
    const text = reason.replace(/\s*\r?\n\s*/g, " ").replace(/\.$/, "");
    super(
      `start-up failed at ${step}: ${text}. Run: plexus doctor --check ${check}`,
      extra.cause === undefined ? undefined : { cause: extra.cause },
    );
    this.name = "StartupError";
    this.step = step;
    this.check = check;
    this.reason = reason;
    if (extra.url !== undefined) this.url = extra.url;
  }
}
