// A Server-Sent Events parser for the stream the page reads with `fetch`
// (it sends `Last-Event-ID` itself, which `EventSource` cannot).

/**
 * @typedef {object} SseFrame
 * @property {string} event `message` when the frame names none.
 * @property {string} data
 * @property {string | null} id The frame's own `id:` field, if any.
 */

/**
 * @param {(frame: SseFrame) => void} onFrame
 */
export function createSseParser(onFrame) {
  let buffer = "";
  let event = "";
  let id = /** @type {string | null} */ (null);
  /** @type {string[]} */
  let data = [];

  /** @param {string} line */
  function line(line) {
    if (line === "") {
      if (data.length > 0) {
        onFrame({ event: event || "message", data: data.join("\n"), id });
      }
      event = "";
      id = null;
      data = [];
      return;
    }
    if (line.startsWith(":")) return;
    const colon = line.indexOf(":");
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? "" : line.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
    else if (field === "id") id = value;
  }

  return {
    /** @param {string} chunk */
    push(chunk) {
      buffer += chunk;
      for (;;) {
        const at = buffer.search(/[\r\n]/);
        if (at < 0) return;
        // A CR at the end may be the first half of a CRLF.
        if (buffer[at] === "\r" && at === buffer.length - 1) return;
        const end = buffer[at] === "\r" && buffer[at + 1] === "\n" ? 2 : 1;
        const text = buffer.slice(0, at);
        buffer = buffer.slice(at + end);
        line(text);
      }
    },
  };
}
