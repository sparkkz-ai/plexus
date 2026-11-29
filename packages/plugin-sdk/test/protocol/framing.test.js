import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import {
  createLineReader,
  createLineTransform,
  encodeMessage,
  formatLine,
  MAX_MESSAGE_BYTES,
} from "../../src/protocol/index.js";

test("protocol:framing-01 encodeMessage and formatLine serialize JSON and append LF", () => {
  const payload = { jsonrpc: "2.0", id: 1, result: { ok: true } };
  const encoded = encodeMessage(payload);
  assert.equal(encoded, '{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
  assert.equal(formatLine(payload), encoded);
});

test("protocol:framing-02 encodeMessage rejects non-objects, arrays, and null", () => {
  assert.throws(() => encodeMessage(null), TypeError);
  assert.throws(() => encodeMessage("string"), TypeError);
  assert.throws(() => encodeMessage(123), TypeError);
  assert.throws(() => encodeMessage([1, 2, 3]), TypeError);
  assert.throws(() => encodeMessage(undefined), TypeError);
});

test("protocol:framing-03 encodeMessage rejects payload exceeding MAX_MESSAGE_BYTES (8 MiB)", () => {
  // Construct object whose serialized UTF-8 bytes exceed 8 MiB (8_388_608)
  const hugeString = "a".repeat(MAX_MESSAGE_BYTES);
  const hugeObj = { id: 1, data: hugeString };
  assert.throws(() => encodeMessage(hugeObj), RangeError);
});

test("protocol:framing-04 createLineReader accepts LF-terminated input", () => {
  const messages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  reader.feed('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
  reader.feed('{"jsonrpc":"2.0","id":2,"result":{"ok":true}}\n');
  reader.end();

  assert.equal(violations.length, 0);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0], {
    jsonrpc: "2.0",
    id: 1,
    result: { ok: true },
  });
  assert.deepEqual(messages[1], {
    jsonrpc: "2.0",
    id: 2,
    result: { ok: true },
  });
});

test("protocol:framing-05 createLineReader accepts CRLF-terminated input and strips CR", () => {
  const messages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  reader.feed('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\r\n');
  reader.feed(
    '{"jsonrpc":"2.0","id":2,"result":{"ok":false,"code":"internal","reason":"err"}}\r\n',
  );
  reader.end();

  assert.equal(violations.length, 0);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0], {
    jsonrpc: "2.0",
    id: 1,
    result: { ok: true },
  });
  assert.deepEqual(messages[1], {
    jsonrpc: "2.0",
    id: 2,
    result: { ok: false, code: "internal", reason: "err" },
  });
});

test("protocol:framing-06 createLineReader handles arbitrary multi-chunk UTF-8 splits across multi-byte characters", () => {
  const messages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  // '🚀' is 4 bytes in UTF-8: 0xF0 0x9F 0x99 0x80
  // '€' is 3 bytes in UTF-8: 0xE2 0x82 0xAC
  // 'é' is 2 bytes in UTF-8: 0xC3 0xA9
  const text = "Plexus 🚀 € é rock!";
  const fullMessage =
    JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true, text } }) +
    "\n";
  const buf = Buffer.from(fullMessage, "utf8");

  // Split into 3-byte chunks to intentionally break across multi-byte code points
  for (let offset = 0; offset < buf.length; offset += 3) {
    const chunk = buf.subarray(offset, Math.min(offset + 3, buf.length));
    reader.feed(chunk);
  }
  reader.end();

  assert.equal(violations.length, 0);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].result.text, text);
});

test("protocol:framing-07 createLineReader rejects UTF-8 BOM as protocol violation", () => {
  const messages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  // UTF-8 BOM is 0xEF 0xBB 0xBF (\uFEFF)
  const bomLine = Buffer.concat([
    Buffer.from([0xef, 0xbb, 0xbf]),
    Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n', "utf8"),
  ]);

  reader.feed(bomLine);
  reader.end();

  assert.equal(messages.length, 0);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /BOM|byte-order mark/i);
});

test("protocol:framing-08 createLineReader rejects JSON-RPC batch arrays as protocol violation", () => {
  const messages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  const batchLine = '[{"jsonrpc":"2.0","id":1,"method":"ping","params":{}}]\n';
  reader.feed(batchLine);
  reader.end();

  assert.equal(messages.length, 0);
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /batch/i);
});

test("protocol:framing-09 createLineReader flags lines exceeding MAX_MESSAGE_BYTES immediately without unbounded memory growth", () => {
  const messages = [];
  const violations = [];
  let readerMemoryBounded = true;
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  // Send a 1 MiB chunk 9 times without newline -> 9 MiB total
  const chunk = Buffer.alloc(1024 * 1024, 0x61); // 'a'
  for (let i = 0; i < 9; i++) {
    reader.feed(chunk);
    // Once violation is triggered, accumulated memory should not continue growing to 9 MiB
    if (
      violations.length > 0 &&
      reader.getBufferedBytes?.() > MAX_MESSAGE_BYTES + 1024
    ) {
      readerMemoryBounded = false;
    }
  }

  // End line
  reader.feed(Buffer.from("\n", "utf8"));
  reader.end();

  assert.equal(messages.length, 0);
  assert.ok(violations.length >= 1);
  assert.match(violations[0].message, /8 MiB|exceeds/i);
  assert.equal(readerMemoryBounded, true);
});

test("protocol:framing-10 createLineReader ignores message without id when valid JSON, but reports invalid JSON as violation", () => {
  const messages = [];
  const violations = [];
  const reader = createLineReader(
    (msg) => messages.push(msg),
    (err) => violations.push(err),
  );

  // Valid JSON notification without id (must not crash/violate, ignored per 4.2)
  reader.feed('{"jsonrpc":"2.0","method":"notify","params":{}}\n');
  assert.equal(violations.length, 0);
  assert.equal(messages.length, 0);

  // Valid response with id (accepted)
  reader.feed('{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
  assert.equal(violations.length, 0);
  assert.equal(messages.length, 1);

  // Invalid JSON (crash condition per 4.2)
  reader.feed("not-json-at-all\n");
  assert.equal(violations.length, 1);
  assert.match(violations[0].message, /JSON/i);
});

test("protocol:framing-11 createLineTransform transforms stream chunks into parsed protocol message objects", async () => {
  const transform = createLineTransform();
  const input = new Readable({
    read() {
      this.push(
        '{"jsonrpc":"2.0","id":1,"method":"describe","params":{"protocol":1,"plexus_version":"1.0.0"}}\n',
      );
      this.push('{"jsonrpc":"2.0","id":2,"method":"ping","params":{}}\n');
      this.push(null);
    },
  });

  const received = [];
  for await (const msg of input.pipe(transform)) {
    received.push(msg);
  }

  assert.equal(received.length, 2);
  assert.equal(received[0].id, 1);
  assert.equal(received[0].method, "describe");
  assert.equal(received[1].id, 2);
  assert.equal(received[1].method, "ping");
});
