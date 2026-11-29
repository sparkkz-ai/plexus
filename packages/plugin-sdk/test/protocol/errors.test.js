import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CommandError,
  mapPluginCodeToRegistryCode,
  PLUGIN_FAIL_CODES,
  PLUGIN_RETURNED_CODES,
  PLUGIN_TO_REGISTRY_CODE_MAP,
  SERVER_SYNTHESISED_CODES,
  toCommandError,
} from "../../src/protocol/index.js";

test("protocol:errors-unsupported mapPluginCodeToRegistryCode maps unsupported to unsupported", () => {
  assert.equal(mapPluginCodeToRegistryCode("unsupported"), "unsupported");
  const err = toCommandError({
    ok: false,
    code: "unsupported",
    reason: "Feature not supported",
  });
  assert.equal(err.code, "unsupported");
  assert.equal(err.details.plugin_code, "unsupported");
  assert.equal(err.details.reason, "Feature not supported");
});

test("protocol:errors-invalid mapPluginCodeToRegistryCode maps invalid to invalid with field pointer", () => {
  assert.equal(mapPluginCodeToRegistryCode("invalid"), "invalid");
  const err = toCommandError({
    ok: false,
    code: "invalid",
    reason: "Number out of range",
    field: "/target/number",
  });
  assert.equal(err.code, "invalid");
  assert.equal(err.details.plugin_code, "invalid");
  assert.equal(err.details.reason, "Number out of range");
  assert.equal(err.details.field, "/target/number");
});

test("protocol:errors-not_found mapPluginCodeToRegistryCode maps not_found to not_found", () => {
  assert.equal(mapPluginCodeToRegistryCode("not_found"), "not_found");
  const err = toCommandError({
    ok: false,
    code: "not_found",
    reason: "Entity does not exist",
  });
  assert.equal(err.code, "not_found");
  assert.equal(err.details.plugin_code, "not_found");
  assert.equal(err.details.reason, "Entity does not exist");
});

test("protocol:errors-conflict mapPluginCodeToRegistryCode maps conflict to conflict", () => {
  assert.equal(mapPluginCodeToRegistryCode("conflict"), "conflict");
  const err = toCommandError({
    ok: false,
    code: "conflict",
    reason: "Non-fast-forward push",
  });
  assert.equal(err.code, "conflict");
  assert.equal(err.details.plugin_code, "conflict");
  assert.equal(err.details.reason, "Non-fast-forward push");
});

test("protocol:errors-refused mapPluginCodeToRegistryCode maps refused to conflict", () => {
  assert.equal(mapPluginCodeToRegistryCode("refused"), "conflict");
  const err = toCommandError({
    ok: false,
    code: "refused",
    reason: "Refused: children kept",
  });
  assert.equal(err.code, "conflict");
  assert.equal(err.details.plugin_code, "refused");
  assert.equal(err.details.reason, "Refused: children kept");
});

test("protocol:errors-internal mapPluginCodeToRegistryCode maps internal to internal", () => {
  assert.equal(mapPluginCodeToRegistryCode("internal"), "internal");
  const err = toCommandError({
    ok: false,
    code: "internal",
    reason: "Uncaught exception",
  });
  assert.equal(err.code, "internal");
  assert.equal(err.details.plugin_code, "internal");
  assert.equal(err.details.reason, "Uncaught exception");
});

test("protocol:errors-unauthorized mapPluginCodeToRegistryCode maps unauthorized to unavailable", () => {
  assert.equal(mapPluginCodeToRegistryCode("unauthorized"), "unavailable");
  const err = toCommandError({
    ok: false,
    code: "unauthorized",
    reason: "Token rejected",
  });
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "unauthorized");
  assert.equal(err.details.reason, "Token rejected");
});

test("protocol:errors-rate_limited mapPluginCodeToRegistryCode maps rate_limited to unavailable with retry_after_s", () => {
  assert.equal(mapPluginCodeToRegistryCode("rate_limited"), "unavailable");
  const err = toCommandError({
    ok: false,
    code: "rate_limited",
    reason: "Too many requests",
    retry_after_s: 60,
  });
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "rate_limited");
  assert.equal(err.details.reason, "Too many requests");
  assert.equal(err.details.retry_after_s, 60);
});

test("protocol:errors-unavailable mapPluginCodeToRegistryCode maps unavailable to unavailable", () => {
  assert.equal(mapPluginCodeToRegistryCode("unavailable"), "unavailable");
  const err = toCommandError({
    ok: false,
    code: "unavailable",
    reason: "Host unreachable",
  });
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "unavailable");
  assert.equal(err.details.reason, "Host unreachable");
});

test("protocol:errors-timeout mapPluginCodeToRegistryCode maps timeout to unavailable", () => {
  assert.equal(mapPluginCodeToRegistryCode("timeout"), "unavailable");
  const err = toCommandError({
    ok: false,
    code: "timeout",
    reason: "Call timed out after 30s",
  });
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "timeout");
  assert.equal(err.details.reason, "Call timed out after 30s");
});

test("protocol:errors-crashed mapPluginCodeToRegistryCode maps crashed to unavailable", () => {
  assert.equal(mapPluginCodeToRegistryCode("crashed"), "unavailable");
  const err = toCommandError({
    ok: false,
    code: "crashed",
    reason: "Process crashed on signal",
  });
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "crashed");
  assert.equal(err.details.reason, "Process crashed on signal");
});

test("protocol:errors-disabled mapPluginCodeToRegistryCode maps disabled to unavailable", () => {
  assert.equal(mapPluginCodeToRegistryCode("disabled"), "unavailable");
  const err = toCommandError({
    ok: false,
    code: "disabled",
    reason: "Plugin is disabled",
  });
  assert.equal(err.code, "unavailable");
  assert.equal(err.details.plugin_code, "disabled");
  assert.equal(err.details.reason, "Plugin is disabled");
});

test("protocol:errors-command-error toCommandError returns CommandError instance with details and message", () => {
  const pluginFailure = {
    ok: false,
    code: "rate_limited",
    reason: "Secondary rate limit",
    retry_after_s: 30,
  };
  const customMessage = "GitHub API rate limit exceeded";
  const err = toCommandError(pluginFailure, customMessage);

  assert.ok(err instanceof Error);
  assert.ok(err instanceof CommandError);
  assert.equal(err.code, "unavailable");
  assert.equal(err.message, customMessage);
  assert.deepEqual(err.details, {
    plugin_code: "rate_limited",
    reason: "Secondary rate limit",
    retry_after_s: 30,
  });
  assert.deepEqual(err.toJSON(), {
    code: "unavailable",
    message: customMessage,
    details: {
      plugin_code: "rate_limited",
      reason: "Secondary rate limit",
      retry_after_s: 30,
    },
  });
});

test("protocol:errors-unknown mapPluginCodeToRegistryCode throws on unknown plugin code", () => {
  assert.throws(
    () => mapPluginCodeToRegistryCode("unknown_code"),
    /Unknown plugin fail code/,
  );
  assert.throws(
    () => toCommandError({ ok: false, code: "bad", reason: "x" }),
    /Unknown plugin fail code/,
  );
});

test("protocol:errors-codes-set confirms all 12 protocol codes and categorizes server-synthesised vs plugin-returned", () => {
  assert.equal(PLUGIN_FAIL_CODES.length, 12);
  assert.equal(PLUGIN_RETURNED_CODES.length, 9);
  assert.equal(SERVER_SYNTHESISED_CODES.length, 3);

  for (const code of PLUGIN_FAIL_CODES) {
    assert.ok(code in PLUGIN_TO_REGISTRY_CODE_MAP);
    assert.ok(typeof mapPluginCodeToRegistryCode(code) === "string");
  }
});
