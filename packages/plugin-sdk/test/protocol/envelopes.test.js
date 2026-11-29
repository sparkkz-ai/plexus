import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildFailResponse,
  buildFailResult,
  buildOkResponse,
  buildOkResult,
  buildRequest,
  buildRpcErrorResponse,
  isFailResult,
  isOkResult,
  isRequest,
  isResponse,
  isSupportedProtocolVersion,
  normalizeResponse,
  PROTOCOL_VERSION,
  RPC_ERRORS,
  validateFailResult,
  validateOkResult,
  validateRequest,
  validateResponse,
} from "../../src/protocol/index.js";

test("protocol:envelopes-01 buildRequest creates valid JSON-RPC 2.0 request envelope", () => {
  const req = buildRequest(1, "describe", {
    protocol: 1,
    plexus_version: "1.0.0",
  });
  assert.deepEqual(req, {
    jsonrpc: "2.0",
    id: 1,
    method: "describe",
    params: { protocol: 1, plexus_version: "1.0.0" },
  });
  assert.equal(isRequest(req), true);
  assert.deepEqual(validateRequest(req), { valid: true });
});

test("protocol:envelopes-02 buildRequest rejects invalid id, method, or non-object params", () => {
  assert.throws(() => buildRequest(0, "ping", {}), TypeError);
  assert.throws(() => buildRequest(-1, "ping", {}), TypeError);
  assert.throws(() => buildRequest(1.5, "ping", {}), TypeError);
  assert.throws(() => buildRequest("1", "ping", {}), TypeError);

  assert.throws(() => buildRequest(1, "", {}), TypeError);
  assert.throws(() => buildRequest(1, "123invalid", {}), TypeError);
  assert.throws(() => buildRequest(1, "actions.send.extra", {}), TypeError);

  assert.throws(() => buildRequest(1, "ping", null), TypeError);
  assert.throws(() => buildRequest(1, "ping", [1, 2]), TypeError);
  assert.throws(() => buildRequest(1, "ping", "not-object"), TypeError);
});

test("protocol:envelopes-03 buildOkResponse and buildFailResponse build valid response envelopes", () => {
  const okResult = buildOkResult({ version: "1.0.0" });
  assert.equal(isOkResult(okResult), true);
  assert.deepEqual(validateOkResult(okResult), { valid: true });

  const okRes = buildOkResponse(1, okResult);
  assert.deepEqual(okRes, {
    jsonrpc: "2.0",
    id: 1,
    result: { ok: true, version: "1.0.0" },
  });
  assert.equal(isResponse(okRes), true);
  assert.deepEqual(validateResponse(okRes), { valid: true });

  const failRes = buildFailResponse(2, {
    ok: false,
    code: "not_found",
    reason: "session not found",
  });
  assert.deepEqual(failRes, {
    jsonrpc: "2.0",
    id: 2,
    result: { ok: false, code: "not_found", reason: "session not found" },
  });
  assert.equal(isResponse(failRes), true);
  assert.deepEqual(validateResponse(failRes), { valid: true });
});

test("protocol:envelopes-04 buildRpcErrorResponse builds valid JSON-RPC protocol error envelopes", () => {
  const errRes = buildRpcErrorResponse(1, {
    code: RPC_ERRORS.METHOD_NOT_FOUND,
    message: "Method not found",
  });
  assert.deepEqual(errRes, {
    jsonrpc: "2.0",
    id: 1,
    error: {
      code: -32601,
      message: "Method not found",
    },
  });
  assert.equal(isResponse(errRes), true);
  assert.deepEqual(validateResponse(errRes), { valid: true });
});

test("protocol:envelopes-05 buildFailResult enforces strict schema allowing only allowed fields", () => {
  const validFail = buildFailResult("invalid", "target missing", {
    field: "/target/number",
  });
  assert.deepEqual(validFail, {
    ok: false,
    code: "invalid",
    reason: "target missing",
    field: "/target/number",
  });
  assert.equal(isFailResult(validFail), true);
  assert.deepEqual(validateFailResult(validFail), { valid: true });

  const rateLimitFail = buildFailResult("rate_limited", "slow down", {
    retry_after_s: 15,
  });
  assert.deepEqual(rateLimitFail, {
    ok: false,
    code: "rate_limited",
    reason: "slow down",
    retry_after_s: 15,
  });
  assert.equal(isFailResult(rateLimitFail), true);
  assert.deepEqual(validateFailResult(rateLimitFail), { valid: true });

  // Unknown fields must be rejected in strict fail results
  assert.throws(
    () => buildFailResult("internal", "bad", { unexpectedField: "forbidden" }),
    TypeError,
  );
  assert.equal(
    validateFailResult({
      ok: false,
      code: "internal",
      reason: "bad",
      unexpected: 1,
    }).valid,
    false,
  );
});

test("protocol:envelopes-06 normalizeResponse maps -32601 (METHOD_NOT_FOUND) to unsupported fail result", () => {
  const rpcErrorResponse = {
    jsonrpc: "2.0",
    id: 10,
    error: {
      code: RPC_ERRORS.METHOD_NOT_FOUND,
      message: "Method actions.unknown not found",
    },
  };

  const normalized = normalizeResponse(rpcErrorResponse);
  assert.deepEqual(normalized, {
    ok: false,
    code: "unsupported",
    reason: "Method actions.unknown not found",
  });
});

test("protocol:envelopes-07 normalizeResponse maps other RPC protocol errors to internal fail result", () => {
  const errorCodes = [
    RPC_ERRORS.PARSE_ERROR,
    RPC_ERRORS.INVALID_REQUEST,
    RPC_ERRORS.INVALID_PARAMS,
    RPC_ERRORS.INTERNAL_ERROR,
  ];

  for (const code of errorCodes) {
    const res = {
      jsonrpc: "2.0",
      id: 11,
      error: { code, message: `Fault ${code}` },
    };
    const normalized = normalizeResponse(res);
    assert.deepEqual(normalized, {
      ok: false,
      code: "internal",
      reason: `Fault ${code}`,
    });
  }
});

test("protocol:envelopes-08 normalizeResponse preserves valid result envelopes", () => {
  const okRes = { jsonrpc: "2.0", id: 12, result: { ok: true, count: 5 } };
  assert.deepEqual(normalizeResponse(okRes), { ok: true, count: 5 });

  const failRes = {
    jsonrpc: "2.0",
    id: 13,
    result: { ok: false, code: "refused", reason: "Kept children exist" },
  };
  assert.deepEqual(normalizeResponse(failRes), {
    ok: false,
    code: "refused",
    reason: "Kept children exist",
  });
});

test("protocol:envelopes-09 isSupportedProtocolVersion checks protocol === 1", () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.equal(isSupportedProtocolVersion(1), true);
  assert.equal(isSupportedProtocolVersion(0), false);
  assert.equal(isSupportedProtocolVersion(2), false);
  assert.equal(isSupportedProtocolVersion("1"), false);
  assert.equal(isSupportedProtocolVersion(null), false);
  assert.equal(isSupportedProtocolVersion(undefined), false);
});
