import { Buffer } from "node:buffer";
import { Transform } from "node:stream";

/**
 * Maximum permitted message byte length (8 MiB UTF-8 encoded).
 * Spec section 4.1: "A message must be at most 8 MiB. A longer line from a plugin is a crash; the server never sends one."
 */
export const MAX_MESSAGE_BYTES = 8 * 1024 * 1024; // 8_388_608 bytes

/**
 * Error raised when line protocol framing, encoding, or format is violated.
 */
export class ProtocolViolationError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = "PROTOCOL_VIOLATION") {
    super(message);
    this.name = "ProtocolViolationError";
    this.code = code;
  }
}

/**
 * Serializes a JSON-RPC message object to UTF-8 line protocol format.
 * Validates non-null object, ensures UTF-8 byte length <= MAX_MESSAGE_BYTES,
 * and appends a single trailing newline ('\n').
 *
 * @param {unknown} obj
 * @returns {string}
 */
export function encodeMessage(obj) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    throw new TypeError("Message must be a non-null plain object");
  }

  const json = JSON.stringify(obj);
  const byteLength = Buffer.byteLength(json, "utf8");

  if (byteLength > MAX_MESSAGE_BYTES) {
    throw new RangeError(
      `Message byte length (${byteLength}) exceeds MAX_MESSAGE_BYTES (${MAX_MESSAGE_BYTES})`,
    );
  }

  return `${json}\n`;
}

/**
 * Alias for encodeMessage.
 */
export const formatLine = encodeMessage;

/**
 * @callback MessageCallback
 * @param {Record<string, unknown>} msg
 * @param {string} rawLine
 */

/**
 * @callback ViolationCallback
 * @param {ProtocolViolationError} error
 * @param {string} [code]
 * @param {string} [rawLine]
 */

/**
 * @typedef {object} LineReaderOptions
 * @property {MessageCallback} [onMessage]
 * @property {ViolationCallback} [onProtocolViolation]
 * @property {number} [maxMessageBytes]
 * @property {boolean} [ignoreIdless]
 * @property {((parsed: Record<string, unknown>, rawLine: string) => void)} [onIdless]
 */

/**
 * Creates a streaming line reader that parses newline-delimited JSON-RPC messages.
 *
 * Handles:
 * - Arbitrary multi-chunk splits without corrupting multi-byte UTF-8 sequences
 * - Both LF ('\n') and CRLF ('\r\n') line endings (stripping optional '\r')
 * - Rejection of UTF-8 BOM (0xEF 0xBB 0xBF / \uFEFF)
 * - Immediate detection of lines exceeding MAX_MESSAGE_BYTES without unbounded memory accumulation
 * - Rejection of JSON-RPC batch arrays ('[...]')
 * - Ignoring valid JSON messages without an 'id' per spec 4.2 (unless onIdless is provided)
 *
 * @param {MessageCallback | LineReaderOptions} onMessageOrOptions
 * @param {ViolationCallback} [maybeOnProtocolViolation]
 * @param {LineReaderOptions} [maybeOptions]
 */
export function createLineReader(
  onMessageOrOptions,
  maybeOnProtocolViolation,
  maybeOptions,
) {
  /** @type {MessageCallback} */
  let onMessage;
  /** @type {ViolationCallback} */
  let onProtocolViolation;
  /** @type {LineReaderOptions} */
  let options;

  if (typeof onMessageOrOptions === "function") {
    onMessage = onMessageOrOptions;
    onProtocolViolation =
      maybeOnProtocolViolation ||
      ((err) => {
        throw err;
      });
    options = maybeOptions || {};
  } else {
    options = onMessageOrOptions || {};
    onMessage = options.onMessage || (() => {});
    onProtocolViolation =
      options.onProtocolViolation ||
      ((err) => {
        throw err;
      });
  }

  const maxMessageBytes = options.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  const ignoreIdless = options.ignoreIdless ?? true;
  const onIdless = options.onIdless;

  /** @type {Buffer[]} */
  const chunks = [];
  let bufferedBytes = 0;
  let discarding = false;

  return {
    /**
     * Feeds a chunk of data (Buffer, Uint8Array, or string) to the reader.
     * @param {Buffer | Uint8Array | string} data
     */
    feed(data) {
      /** @type {Buffer} */
      let buf;
      if (typeof data === "string") {
        buf = Buffer.from(data, "utf8");
      } else if (Buffer.isBuffer(data)) {
        buf = data;
      } else {
        buf = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      }

      let start = 0;
      while (start < buf.length) {
        const idx = buf.indexOf(0x0a, start); // 0x0A is '\n'

        if (idx === -1) {
          // No newline in remainder of this chunk
          const sliceLen = buf.length - start;
          if (discarding) {
            // Already exceeding max size, discard without buffering
            start = buf.length;
            break;
          }

          if (bufferedBytes + sliceLen > maxMessageBytes) {
            discarding = true;
            chunks.length = 0;
            bufferedBytes = 0;
            onProtocolViolation(
              new ProtocolViolationError(
                `Message line exceeds maximum allowed length of ${maxMessageBytes} bytes (8 MiB)`,
                "LINE_TOO_LONG",
              ),
              "LINE_TOO_LONG",
            );
            start = buf.length;
            break;
          }

          chunks.push(buf.subarray(start, buf.length));
          bufferedBytes += sliceLen;
          start = buf.length;
          break;
        }

        // Newline found at idx
        const slice = buf.subarray(start, idx);
        start = idx + 1;

        if (discarding) {
          // The over-limit line has terminated at this newline; reset discarding state
          discarding = false;
          continue;
        }

        if (bufferedBytes + slice.length > maxMessageBytes) {
          chunks.length = 0;
          bufferedBytes = 0;
          onProtocolViolation(
            new ProtocolViolationError(
              `Message line exceeds maximum allowed length of ${maxMessageBytes} bytes (8 MiB)`,
              "LINE_TOO_LONG",
            ),
            "LINE_TOO_LONG",
          );
          continue;
        }

        /** @type {Buffer} */
        let lineBuffer;
        if (chunks.length === 0) {
          lineBuffer = slice;
        } else {
          chunks.push(slice);
          lineBuffer = Buffer.concat(chunks);
          chunks.length = 0;
        }
        bufferedBytes = 0;

        // Strip trailing CR (0x0D) if present (handles '\r\n')
        if (
          lineBuffer.length > 0 &&
          lineBuffer[lineBuffer.length - 1] === 0x0d
        ) {
          lineBuffer = lineBuffer.subarray(0, lineBuffer.length - 1);
        }

        // Reject UTF-8 BOM if present (0xEF 0xBB 0xBF)
        if (
          lineBuffer.length >= 3 &&
          lineBuffer[0] === 0xef &&
          lineBuffer[1] === 0xbb &&
          lineBuffer[2] === 0xbf
        ) {
          onProtocolViolation(
            new ProtocolViolationError(
              "UTF-8 byte-order mark (BOM) is not allowed",
              "BOM_NOT_ALLOWED",
            ),
            "BOM_NOT_ALLOWED",
          );
          continue;
        }

        const lineStr = lineBuffer.toString("utf8");

        // Check for Unicode BOM character in string
        if (lineStr.charCodeAt(0) === 0xfeff) {
          onProtocolViolation(
            new ProtocolViolationError(
              "UTF-8 byte-order mark (BOM) is not allowed",
              "BOM_NOT_ALLOWED",
            ),
            "BOM_NOT_ALLOWED",
            lineStr,
          );
          continue;
        }

        // Reject JSON-RPC batch arrays ('[...]')
        const trimmed = lineStr.trim();
        if (trimmed.startsWith("[")) {
          onProtocolViolation(
            new ProtocolViolationError(
              "JSON-RPC batch arrays are invalid in plugin protocol",
              "BATCH_NOT_ALLOWED",
            ),
            "BATCH_NOT_ALLOWED",
            lineStr,
          );
          continue;
        }

        // Parse JSON
        /** @type {Record<string, unknown>} */
        let parsed;
        try {
          parsed = JSON.parse(lineStr);
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          onProtocolViolation(
            new ProtocolViolationError(
              `Invalid JSON: ${errMsg}`,
              "INVALID_JSON",
            ),
            "INVALID_JSON",
            lineStr,
          );
          continue;
        }

        if (
          parsed === null ||
          typeof parsed !== "object" ||
          Array.isArray(parsed)
        ) {
          onProtocolViolation(
            new ProtocolViolationError(
              "Message must be a non-array JSON object",
              "NON_OBJECT",
            ),
            "NON_OBJECT",
            lineStr,
          );
          continue;
        }

        // Per spec 4.2:
        // "The server ignores a message without an id from a plugin and counts it as a crash only if it is not valid JSON."
        if (parsed.id === undefined) {
          if (onIdless) {
            onIdless(parsed, lineStr);
          } else if (!ignoreIdless) {
            onMessage(parsed, lineStr);
          }
          continue;
        }

        onMessage(parsed, lineStr);
      }
    },

    /**
     * Signals stream end.
     */
    end() {
      if (discarding) {
        discarding = false;
        chunks.length = 0;
        bufferedBytes = 0;
        return;
      }

      if (bufferedBytes > 0 || chunks.length > 0) {
        onProtocolViolation(
          new ProtocolViolationError(
            "Incomplete line at stream end (missing newline terminator)",
            "UNTERMINATED_LINE",
          ),
          "UNTERMINATED_LINE",
        );
        chunks.length = 0;
        bufferedBytes = 0;
      }
    },

    /**
     * Returns the number of currently buffered line bytes.
     * @returns {number}
     */
    getBufferedBytes() {
      return bufferedBytes;
    },
  };
}

/**
 * Creates a stream.Transform that receives raw stream chunks and emits parsed JSON-RPC message objects.
 *
 * @param {LineReaderOptions} [options]
 * @returns {Transform}
 */
export function createLineTransform(options = {}) {
  /** @type {Transform} */
  let transform;

  const reader = createLineReader({
    ...options,
    onMessage: (msg, rawLine) => {
      transform.push(msg);
      options.onMessage?.(msg, rawLine);
    },
    onProtocolViolation: (err, code, rawLine) => {
      transform.destroy(err);
      options.onProtocolViolation?.(err, code, rawLine);
    },
  });

  transform = new Transform({
    objectMode: true,
    transform(chunk, _encoding, callback) {
      try {
        reader.feed(chunk);
        callback();
      } catch (err) {
        callback(err instanceof Error ? err : new Error(String(err)));
      }
    },
    flush(callback) {
      try {
        reader.end();
        callback();
      } catch (err) {
        callback(err instanceof Error ? err : new Error(String(err)));
      }
    },
  });

  return transform;
}
