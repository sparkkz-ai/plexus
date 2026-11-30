// Unit tests for the pure rules of Settings > Storage, Backup and Doctor and
// of first-run setup (ux/settings.md sections 1.4, 1.5, 2 and 4, plan DB-8).

import assert from "node:assert/strict";
import test from "node:test";
import {
  canFinishSetup,
  needsSetup,
  SETUP_SEEN,
  setupChecks,
  sizeText,
  sortFindings,
  storageParts,
} from "../../../src/dashboard/shell/assets/upkeep-data.js";

const NOW = new Date("2027-03-03T10:00:00Z");

/**
 * @param {string} check
 * @param {"error" | "warn" | "info"} severity
 */
const finding = (check, severity) => ({
  check,
  severity,
  message: `${check} ${severity}`,
  fix: null,
});

/** The inputs of `setupChecks` for a healthy folder. */
function healthy() {
  return {
    status: { host: "host-orca", runtime: "runtime-claude-code" },
    plugins: [
      { id: "host-orca", state: "ready" },
      { id: "runtime-claude-code", state: "ready" },
    ],
    secrets: [
      {
        name: "github_token",
        declared_by: ["integration-github"],
        present: true,
        backend: "keychain",
      },
    ],
    backup: { last: "2027-03-03T09:00:00Z", warn: false },
    policy: { outlets: [{ outlet: "github", mode: "ask" }] },
    doctor: { ok: true, findings: [finding("size", "info")] },
    now: NOW,
  };
}

test("plan:DB-8-1 findings sort error, warn, info and info findings are kept apart", () => {
  const sorted = sortFindings([
    finding("a", "info"),
    finding("b", "warn"),
    finding("c", "error"),
    finding("d", "warn"),
    finding("e", "info"),
  ]);
  assert.deepEqual(
    sorted.shown.map((f) => f.check),
    ["c", "b", "d"],
  );
  assert.deepEqual(
    sorted.info.map((f) => f.check),
    ["a", "e"],
  );
});

test("plan:DB-8-2 setup checks: ready plugins and present secrets pass; a missing secret or no backup warns", () => {
  const ok = setupChecks(healthy());
  assert.equal(needsSetup(ok), false);
  assert.equal(canFinishSetup(ok), true);
  assert.deepEqual(
    ok.map((r) => [r.id, r.state]),
    [
      ["host", "ok"],
      ["runtime", "ok"],
      ["secret:github_token", "ok"],
      ["backup", "ok"],
      ["policy", "ok"],
      ["doctor", "ok"],
    ],
  );
  assert.equal(ok[0].text, "host-orca ready");
  assert.equal(ok[4].text, "every outlet is ask (you approve).");

  const input = healthy();
  input.secrets[0].present = false;
  input.backup = /** @type {any} */ ({ last: null, warn: true });
  const rows = setupChecks(input);
  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId["secret:github_token"].state, "warn");
  assert.equal(byId["secret:github_token"].text, "secret github_token missing");
  assert.equal(byId["secret:github_token"].label, "integration-github");
  assert.equal(byId.backup.state, "warn");
  assert.equal(byId.backup.text, "no backup yet");
  assert.equal(needsSetup(rows), true);
  assert.equal(canFinishSetup(rows), true, "warnings may remain");
  assert.equal(SETUP_SEEN, "px.setup.seen");
});

test("plan:DB-8-3 setup checks: a failed host, a missing runtime or doctor errors block Done", () => {
  const failed = healthy();
  failed.plugins[0].state = "failed";
  const r1 = setupChecks(failed);
  assert.equal(r1[0].state, "error");
  assert.equal(r1[0].text, "host-orca failed");
  assert.equal(canFinishSetup(r1), false);

  const none = healthy();
  none.status = /** @type {any} */ ({ host: "host-orca", runtime: null });
  const r2 = setupChecks(none);
  assert.equal(r2[1].state, "error");
  assert.equal(canFinishSetup(r2), false);

  const doc = healthy();
  doc.doctor = {
    ok: false,
    findings: [
      finding("a", "error"),
      finding("b", "warn"),
      finding("c", "warn"),
    ],
  };
  const r3 = setupChecks(doc);
  const doctor = r3.find((r) => r.id === "doctor");
  assert.equal(doctor?.state, "error");
  assert.equal(doctor?.text, "1 error, 2 warnings");
  assert.equal(canFinishSetup(r3), false);

  const loose = healthy();
  loose.policy.outlets.push({ outlet: "slack", mode: "auto" });
  const policy = setupChecks(loose).find((r) => r.id === "policy");
  assert.equal(policy?.text, "1 of 2 outlets is not ask: slack.");
});

test("plan:DB-8-4 storage sizes are shown in decimal units and each area has a share of the total", () => {
  assert.equal(sizeText(1_400_000_000), "1.4 GB");
  assert.equal(sizeText(2_500_000), "2.5 MB");
  assert.equal(sizeText(1_500), "1.5 KB");
  assert.equal(sizeText(12), "12 B");
  const parts = storageParts({
    areas: { git: 300e6, attachments: 900e6, database: 100e6, logs: 100e6 },
    total: 1400e6,
    threshold: 2e9,
    warn: false,
  });
  assert.deepEqual(
    parts.map((p) => `${p.label} ${p.text}`),
    [
      "git 300.0 MB",
      "attachments 900.0 MB",
      "database 100.0 MB",
      "logs 100.0 MB",
    ],
  );
  assert.equal(Math.round(parts[1].share * 100), 45);
});
