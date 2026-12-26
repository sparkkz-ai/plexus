import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mintToken, PREFIX } from "../../../src/core/auth/tokens.js";
import { knownSecrets, USER_TOKEN } from "../../../src/core/secrets/index.js";
import { OPTS, openAuthHarness } from "./harness.js";

const SID = "S-1-5-21-1111-2222-3333-1001";

/** @param {{ file: string, args: string[] }[]} calls */
function fakeExec(calls) {
  return async (/** @type {string} */ file, /** @type {string[]} */ args) => {
    assert.ok(path.win32.isAbsolute(file), `${file} is looked up on PATH`);
    const name = path.win32.basename(file);
    calls.push({ file: name, args });
    if (name === "whoami.exe") return { stdout: `"host\\user","${SID}"\r\n` };
    return { stdout: "" };
  };
}

/** @param {string} rel */
const source = (rel) =>
  fs.readFile(
    fileURLToPath(new URL(`../../../src/${rel}`, import.meta.url)),
    "utf8",
  );

test("plan:FU-9-1 the shared helper grants the user's SID alone, files (F) and folders (OI)(CI)(F)", async () => {
  const { windowsOwnerOnly } = await import(
    "../../../src/core/auth/owner-only.js"
  );
  /** @type {{ file: string, args: string[] }[]} */
  const calls = [];
  await windowsOwnerOnly(fakeExec(calls), "C:\\x\\file");
  await windowsOwnerOnly(fakeExec(calls), "C:\\x\\dir", true);
  assert.deepEqual(calls, [
    { file: "whoami.exe", args: ["/user", "/fo", "csv", "/nh"] },
    {
      file: "icacls.exe",
      args: ["C:\\x\\file", "/inheritance:r", "/grant:r", `*${SID}:(F)`],
    },
    { file: "whoami.exe", args: ["/user", "/fo", "csv", "/nh"] },
    {
      file: "icacls.exe",
      args: ["C:\\x\\dir", "/inheritance:r", "/grant:r", `*${SID}:(OI)(CI)(F)`],
    },
  ]);
  await assert.rejects(
    windowsOwnerOnly(async () => ({ stdout: "nothing" }), "C:\\x\\file"),
    /cannot read the user SID/,
  );
});

test("plan:FU-9-2 the agent file and the CLI token cache both use the one helper", async () => {
  for (const rel of ["core/auth/agent-file.js", "front/cli/token.js"]) {
    const text = await source(rel);
    assert.ok(
      /from "(\.\/|(\.\.\/)+core\/auth\/)owner-only\.js"/.test(text),
      `${rel} does not import the helper`,
    );
    assert.ok(!text.includes("icacls.exe"), `${rel} keeps its own copy`);
  }
});

test(
  "plan:FU-9-3 a log line containing the user token is redacted, before and after auth.rotate",
  OPTS,
  async (t) => {
    const h = await openAuthHarness(t);
    const user = mintToken(PREFIX.user, () => Buffer.alloc(32, 201));
    h.secrets.items.set(USER_TOKEN, user);
    const who = await h.call("auth.whoami", {}, { token: user });
    assert.equal(who.ok, true, JSON.stringify(who));
    assert.equal(
      knownSecrets.redact(`token ${user} end`),
      "token [redacted] end",
    );

    const res = await h.call(
      "auth.rotate",
      { credential: "user" },
      { token: user },
    );
    assert.equal(res.ok, true, JSON.stringify(res));
    const next = /** @type {string} */ (h.secrets.items.get(USER_TOKEN));
    assert.notEqual(next, user);
    assert.equal(knownSecrets.redact(`token ${next}`), "token [redacted]");
  },
);
