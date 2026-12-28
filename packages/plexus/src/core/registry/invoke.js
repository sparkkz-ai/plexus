// `invoke(name, input, request)`: the one function every front end calls
// (API README section 1.2, steps 1 to 9).

import { errorText } from "../util/index.js";
import { failure, INTERNAL_MESSAGE, isErrorCode } from "./errors.js";
import { DEFAULT_LIMIT, decodeCursor } from "./paging.js";
import { checkRestrictions } from "./restrictions.js";

/**
 * @typedef {import("./load.js").LoadedRegistry} LoadedRegistry
 * @typedef {import("./load.js").CommandEntry} CommandEntry
 * @typedef {import("./load.js").Transport} Transport
 * @typedef {import("./credentials.js").Caller} Caller
 * @typedef {import("./credentials.js").Client} Client
 * @typedef {import("./credentials.js").CredentialSource} CredentialSource
 * @typedef {import("../server/handlers.js").Handler} Handler
 * @typedef {import("../server/handlers.js").HandlerContext} HandlerContext
 * @typedef {import("./errors.js").ErrorCode} ErrorCode
 * @typedef {import("./errors.js").Failure} Failure
 *
 * @typedef {object} Request What a front end passes besides name and input.
 * @property {Transport} transport
 * @property {string} [token] Bearer token, if any.
 * @property {string} [cookie] `plexus_session` cookie, if any.
 * @property {Client} [client] From `X-Plexus-Client`; `other` when absent.
 * @property {string} [request_id] The front end's request id; a new ULID
 *   otherwise.
 *
 * @typedef {object} Success
 * @property {true} ok
 * @property {unknown} result
 * @property {number} rev Global revision.
 */

/** Step-6 codes every command may return besides its listed ones (1.3). */
const COMMON_STEP6 = new Set(["internal", "unavailable"]);

/**
 * Whether a command takes an id in its short form (`$defs/IdIn`), so an
 * ambiguous one may fail `invalid` with `details.matches` (README 4.1).
 * @param {CommandEntry} entry
 */
function takesShortIds(entry) {
  return JSON.stringify(entry.args).includes('"#/$defs/IdIn"');
}

/**
 * The event actor of a caller (data `common.schema.json` `actor`). The agent
 * file token identifies no session; its actor is `agent` (SCR-049).
 * @param {Caller} caller
 * @returns {string | null}
 */
export function actorOf(caller) {
  if (caller.credential === "user") return "user";
  if (caller.session === undefined) {
    return caller.credential === "agent" ? "agent" : null;
  }
  return `session:${caller.session}`;
}

/**
 * @param {object} options
 * @param {LoadedRegistry} options.registry
 * @param {CredentialSource} options.credentials
 * @param {Record<string, Handler>} options.handlers
 * @param {{ storeRev: () => number }} options.state
 * @param {{ run: (cmd: import("../write/index.js").WriteCommand) => Promise<import("../write/index.js").WriteReply> }} [options.writePath]
 *   Needed by handlers that write.
 * @param {(session: string) => Promise<void>} [options.revive] Marks the
 *   calling session live if it is lost: its call proves it is running.
 * @param {() => string} options.ids ULID generator for request ids.
 * @param {(message: string, error: unknown) => void} [options.log]
 */
export function createInvoke(options) {
  const { registry, credentials, handlers, state, writePath, revive, ids } =
    options;
  const log =
    options.log ??
    ((message) => {
      process.stderr.write(`${message}\n`);
    });

  /**
   * Maps a step-6 or step-7 throw to the error shape. A code the command
   * does not list is a defect, reported as `internal`.
   * @param {CommandEntry} entry
   * @param {unknown} err
   * @returns {{ code: ErrorCode, message: string, details: Record<string, unknown> }}
   */
  function commandFailure(entry, err) {
    const e =
      /** @type {{ code?: unknown, message?: unknown, details?: unknown, maintenance?: unknown }} */ (
        err && typeof err === "object" ? err : {}
      );
    const ambiguous =
      e.code === "invalid" &&
      takesShortIds(entry) &&
      Array.isArray(/** @type {any} */ (e.details)?.matches);
    const listed =
      isErrorCode(e.code) &&
      // Compaction's maintenance refusal (behaviour storage.md) covers every write command.
      (e.maintenance === true ||
        ambiguous ||
        COMMON_STEP6.has(e.code) ||
        entry.errors.some((x) => x.code === e.code));
    if (!listed || e.code === "internal") {
      log(`${entry.name} failed: ${errorText(err)}`, err);
      return { code: "internal", message: INTERNAL_MESSAGE, details: {} };
    }
    const details =
      e.details && typeof e.details === "object" && !Array.isArray(e.details)
        ? /** @type {Record<string, unknown>} */ (e.details)
        : {};
    return {
      code: /** @type {ErrorCode} */ (e.code),
      message: typeof e.message === "string" ? e.message : String(e.code),
      details,
    };
  }

  /**
   * @param {string} name
   * @param {unknown} input
   * @param {Request} request
   * @returns {Promise<Success | Failure>}
   */
  return async function invoke(name, input, request) {
    const requestId = request?.request_id ?? ids();
    /**
     * @param {ErrorCode} code
     * @param {string} message
     * @param {Record<string, unknown>} [details]
     * @param {boolean} [unauthenticated]
     */
    const fail = (code, message, details = {}, unauthenticated = false) =>
      failure({
        code,
        message,
        details,
        command: String(name),
        request_id: requestId,
        unauthenticated,
      });

    // Step 1: the command exists on this transport. `client` commands run
    // without the server and never reach `invoke` (SD-1).
    const entry = registry.get(name);
    if (
      !entry ||
      entry.effect === "client" ||
      !entry.transport.includes(request?.transport)
    ) {
      return fail("not_found", `Command ${String(name)} does not exist.`);
    }

    // Step 2: authenticate.
    let identity;
    try {
      identity = await credentials.authenticate({
        token: request.token,
        cookie: request.cookie,
      });
    } catch (err) {
      log(`authentication failed: ${errorText(err)}`, err);
      return fail("internal", INTERNAL_MESSAGE);
    }
    if (!identity) {
      return fail("forbidden", "No valid credential was presented.", {}, true);
    }
    /** @type {Caller} */
    const caller = { ...identity, client: request.client ?? "other" };

    // Step 3: the credential kind may call the command.
    if (!registry.callers(entry).includes(caller.credential)) {
      return fail(
        "forbidden",
        `The ${caller.credential} credential may not call ${entry.name}.`,
      );
    }

    // Step 4: caller restrictions.
    let refused;
    try {
      if (caller.session !== undefined) await revive?.(caller.session);
      refused = await checkRestrictions(entry, input, caller, credentials);
    } catch (err) {
      log(`caller check failed: ${errorText(err)}`, err);
      return fail("internal", INTERNAL_MESSAGE);
    }
    if (refused) return fail("forbidden", refused);

    // Step 5: the input validates against `args`.
    const errors = registry.validateArgs(entry, input);
    if (errors.length > 0) {
      return fail(
        "usage",
        `The input does not match the arguments of ${entry.name}.`,
        { errors },
      );
    }

    // A paginated command's cursor must decode (README 4.5).
    /** @type {import("./paging.js").Page | null} */
    let page = null;
    if (entry.paginated) {
      const args = /** @type {{ limit?: number, cursor?: string }} */ (input);
      const after =
        args.cursor === undefined
          ? null
          : decodeCursor(entry.name, args.cursor);
      if (args.cursor !== undefined && after === null) {
        return fail("usage", "The cursor is not valid.", {
          errors: [{ path: "/cursor", message: "is not a valid cursor" }],
        });
      }
      page = { limit: args.limit ?? DEFAULT_LIMIT, after };
    }

    // Steps 6 and 7: the handler, through the write path when it writes.
    // Step 8 is the write path's deferred render and commit.
    const handler = handlers[entry.name];
    if (typeof handler !== "function") {
      log(`${entry.name} has no handler`, null);
      return fail("internal", INTERNAL_MESSAGE);
    }
    /** @type {number | null} */
    let rev = null;
    const actor = actorOf(caller);
    /** @type {HandlerContext} */
    const ctx = {
      caller,
      entry,
      actor,
      page,
      async write(spec) {
        if (!writePath) throw new Error("invoke has no write path");
        const cmdActor = spec.actor ?? actor;
        if (!cmdActor) throw new Error(`${entry.name} has no event actor`);
        const reply = await writePath.run({
          ...spec,
          command: entry.name,
          actor: cmdActor,
        });
        rev = reply.rev;
        return reply.result;
      },
    };
    let result;
    try {
      result = await handler(input, ctx);
    } catch (err) {
      const f = commandFailure(entry, err);
      return fail(f.code, f.message, f.details);
    }

    // Step 9.
    return {
      ok: true,
      result: result === undefined ? null : result,
      rev: rev ?? state.storeRev(),
    };
  };
}
