// PK-4: the update path (migrations.md Upgrade, MG-07; design section 7).
// A running server older than the installed package keeps answering; the CLI
// and `doctor.run` say so until restart (D17).

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createDoctorCommands } from "../../../src/core/doctor/index.js";
import { createTestCredentialSource } from "../../../src/core/registry/index.js";
import { runCli } from "../../../src/front/cli/index.js";
import { openServerHarness, TEST_TIMEOUT_MS } from "./harness.js";

const OPTS = { timeout: TEST_TIMEOUT_MS };
const AGENT = "pxa_pk4-agent-token";

/**
 * Runs the CLI at `version` against the harness's server.
 * @param {import("./harness.js").ServerHarness} h
 * @param {string} version @param {string[]} argv
 */
async function cli(h, version, argv) {
  const home = path.join(h.rootDir, "home");
  let stdout = "";
  let stderr = "";
  const code = await runCli(argv, {
    env: {
      PLEXUS_DATA: h.dataDir,
      PLEXUS_TOKEN: AGENT,
      XDG_CACHE_HOME: path.join(h.rootDir, "cache"),
      LOCALAPPDATA: path.join(h.rootDir, "cache"),
    },
    cwd: home,
    homedir: home,
    platform: process.platform,
    version,
    ancestorPids: async () => [],
    readStdin: async () => "",
    stdout: { write: (s) => (stdout += s) },
    stderr: { write: (s) => (stderr += s) },
  });
  return { code, stdout, stderr };
}

/** @param {import("./harness.js").ServerHarness} h @param {string} installed */
const startOld = (h, installed) =>
  h.start({
    version: "1.2.0",
    installedVersion: () => installed,
    credentials: createTestCredentialSource({
      tokens: new Map([[AGENT, { credential: "agent" }]]),
    }),
  });

test(
  "behaviour:MG-07 a CLI newer than the server succeeds, warns to restart, and doctor reports version_mismatch",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await startOld(h, "1.3.0");

    const r = await cli(h, "1.3.0", ["job", "list"]);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stderr,
      "Plexus 1.3.0 is installed but the server runs 1.2.0. Run: plexus restart\n",
    );

    const d = await cli(h, "1.3.0", [
      "--json",
      "doctor",
      "--only",
      "version_mismatch",
    ]);
    const findings = JSON.parse(d.stdout).result.findings;
    assert.equal(findings.length, 1);
    assert.equal(findings[0].check, "version_mismatch");
    assert.equal(findings[0].severity, "warn");
    assert.equal(findings[0].fix, "plexus restart");
  },
);

test(
  "plan:PK-4-1 no notice and no version_mismatch when the installed version is the server's",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await startOld(h, "1.2.0");
    const r = await cli(h, "1.2.0", ["job", "list"]);
    assert.equal(r.stderr, "");
    const d = await cli(h, "1.2.0", [
      "--json",
      "doctor",
      "--only",
      "version_mismatch",
    ]);
    assert.deepEqual(JSON.parse(d.stdout).result.findings, []);
  },
);

test(
  "plan:PK-4-2 doctor.run compares the installed version at check time, not the one loaded at start",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    await h.put(
      ".plexus/server.json",
      `${JSON.stringify({ pid: 1, port: 1, version: "1.2.0", api: 1, format_version: 1, started: "2027-03-03T10:00:00+00:00" })}\n`,
    );
    let installed = "1.2.0";
    const { "doctor.run": run } = createDoctorCommands({
      dataDir: h.dataDir,
      configDir: h.configDir,
      env: {},
      installedVersion: () => installed,
    });
    /** @param {string[]} only */
    const found = async (only) =>
      /** @type {any} */ (await run({ only }, /** @type {any} */ ({})))
        .findings;
    assert.deepEqual(await found(["version_mismatch"]), []);
    installed = "1.3.0";
    assert.equal((await found(["version_mismatch"])).length, 1);
  },
);

test(
  "plan:PK-4-3 by default the installed version is read from package.json",
  OPTS,
  async (t) => {
    const h = await openServerHarness(t);
    const pkg = JSON.parse(
      readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
    );
    await h.put(
      ".plexus/server.json",
      `${JSON.stringify({ pid: 1, port: 1, version: pkg.version, api: 1, format_version: 1, started: "2027-03-03T10:00:00+00:00" })}\n`,
    );
    const { "doctor.run": run } = createDoctorCommands({
      dataDir: h.dataDir,
      configDir: h.configDir,
      env: {},
      version: "0.0.1-ignored",
    });
    const r = /** @type {any} */ (
      await run({ only: ["version_mismatch"] }, /** @type {any} */ ({}))
    );
    assert.deepEqual(r.findings, []);
  },
);
