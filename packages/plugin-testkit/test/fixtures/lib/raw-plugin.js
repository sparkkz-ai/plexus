// A hand-written protocol 1 integration plugin used by the broken fixtures.
// It deliberately does not use plexus-plugin-sdk, so each fixture can break
// exactly one rule by overriding one piece.

/**
 * @typedef {{ initialized: boolean, shutdown: boolean, init: any }} RawState
 * @typedef {(params: any, state: RawState, msg: any) => any} Handler
 * @typedef {{
 *   describe?: Record<string, unknown>,
 *   handlers?: Record<string, Handler>,
 *   onUnknown?: (msg: any) => any,
 *   onBatch?: (msgs: any[], handle: (msg: any) => void) => void,
 *   onEnd?: (state: RawState) => void,
 * }} RawOptions
 */

/** @param {unknown} value */
function isRef(value) {
  const ref = /** @type {any} */ (value);
  return (
    ref !== null &&
    typeof ref === "object" &&
    typeof ref.system === "string" &&
    typeof ref.kind === "string" &&
    typeof ref.id === "string"
  );
}

/** @param {string} field */
export function invalid(field) {
  return { ok: false, code: "invalid", reason: "wrong params", field };
}

export function unsupported() {
  return { ok: false, code: "unsupported", reason: "not declared" };
}

/** @param {any} msg */
export function writeMessage(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

/** @param {RawOptions} [opts] */
export function runRawPlugin(opts = {}) {
  /** @type {RawState} */
  const state = { initialized: false, shutdown: false, init: null };
  const describe = {
    ok: true,
    id: process.env.PLEXUS_PLUGIN_ID,
    interface: "integration",
    protocol: 1,
    version: "0.0.1",
    capabilities: { refs: true, poll: false, actions: false },
    max_concurrency: 2,
    ...opts.describe,
  };

  /** @type {Record<string, Handler>} */
  const handlers = {
    describe: () => describe,
    init: (params, st) => {
      st.init = params;
      st.initialized = true;
      return { ok: true };
    },
    ping: () => ({ ok: true }),
    shutdown: (_params, st) => {
      st.shutdown = true;
      return { ok: true };
    },
    "refs.parse": (params) =>
      typeof params.text === "string"
        ? { ok: true, refs: [] }
        : invalid("/text"),
    "refs.get": (params) =>
      Array.isArray(params.refs) && params.refs.every(isRef)
        ? {
            ok: true,
            items: params.refs.map((/** @type {any} */ ref) => ({
              ref,
              ok: false,
              code: "not_found",
            })),
          }
        : invalid("/refs"),
    "refs.watch": unsupported,
    poll: unsupported,
    "actions.list": unsupported,
    "actions.validate": unsupported,
    "actions.preview": unsupported,
    "actions.send": unsupported,
    ...opts.handlers,
  };

  /** @param {any} msg */
  function handle(msg) {
    if (!msg || typeof msg !== "object" || !Number.isInteger(msg.id)) return;
    const handler = handlers[msg.method];
    if (!handler) {
      if (opts.onUnknown) {
        const res = opts.onUnknown(msg);
        if (res !== undefined) {
          writeMessage({ jsonrpc: "2.0", id: msg.id, result: res });
        }
        return;
      }
      writeMessage({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: "Method not found" },
      });
      return;
    }
    const result = handler(msg.params ?? {}, state, msg);
    if (result !== undefined) {
      writeMessage({ jsonrpc: "2.0", id: msg.id, result });
    }
  }

  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    /** @type {any[]} */
    const msgs = [];
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const line = buffer.slice(0, index).replace(/\r$/, "");
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      if (!line) continue;
      try {
        msgs.push(JSON.parse(line));
      } catch {
        writeMessage({
          jsonrpc: "2.0",
          id: null,
          error: { code: -32700, message: "Parse error" },
        });
      }
    }
    if (opts.onBatch) opts.onBatch(msgs, handle);
    else for (const msg of msgs) handle(msg);
  });
  process.stdin.on("end", () => {
    if (opts.onEnd) opts.onEnd(state);
    else process.exit(0);
  });
}

/** Keeps the process alive after stdin closes. */
export function stayAlive() {
  setInterval(() => {}, 1000);
}
