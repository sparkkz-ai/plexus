// The pure rules of Settings > Storage and Doctor and of first-run setup
// (ux/settings.md sections 1.4, 2 and 4).

import { timeText } from "./time.js";

/** Set once the user chooses Done or Skip in first-run setup. */
export const SETUP_SEEN = "px.setup.seen";

/**
 * @typedef {{ check: string, severity: "error" | "warn" | "info", message: string, fix: string | null }} Finding
 * @typedef {{ areas: Record<string, number>, total: number, threshold: number, warn: boolean }} StorageReport
 * @typedef {{ id: string, label: string, state: "ok" | "warn" | "error", text: string, action: string }} SetupCheck
 *   `action`: `plugins`, `secret`, `backup`, `policy` or `doctor`.
 */

const ORDER = { error: 0, warn: 1, info: 2 };

/**
 * Error findings, then warnings; info findings apart (collapsed in the page).
 * @param {Finding[]} findings
 */
export function sortFindings(findings) {
  const shown = findings
    .filter((f) => f.severity !== "info")
    .sort((a, b) => ORDER[a.severity] - ORDER[b.severity]);
  return { shown, info: findings.filter((f) => f.severity === "info") };
}

/**
 * Bytes in decimal units, as the core's size report words them.
 * @param {number} n
 */
export function sizeText(n) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)} KB`;
  return `${n} B`;
}

/**
 * The stacked bar's parts: each area's size and its share of the bar, which
 * spans the warning threshold (or the total, when that is larger).
 * @param {StorageReport} report
 */
export function storageParts(report) {
  const span = Math.max(report.total, report.threshold, 1);
  return ["git", "attachments", "database", "logs"].map((area) => {
    const bytes = report.areas[area] ?? 0;
    return { label: area, bytes, text: sizeText(bytes), share: bytes / span };
  });
}

/**
 * A plugin check (Host, Runtime): ready passes; failed, disabled, missing or
 * not chosen is an error; stopped or starting warns.
 * @param {string} id
 * @param {string} label
 * @param {string | null} plugin
 * @param {{ id: string, state: string }[]} plugins
 * @returns {SetupCheck}
 */
function pluginCheck(id, label, plugin, plugins) {
  if (!plugin) {
    return {
      id,
      label,
      state: "error",
      text: `no ${id} chosen`,
      action: "plugins",
    };
  }
  const found = plugins.find((p) => p.id === plugin);
  if (!found) {
    return {
      id,
      label,
      state: "error",
      text: `${plugin} not installed`,
      action: "plugins",
    };
  }
  const state =
    found.state === "ready"
      ? "ok"
      : found.state === "failed" || found.state === "disabled"
        ? "error"
        : "warn";
  return {
    id,
    label,
    state,
    text: `${plugin} ${found.state}`,
    action: "plugins",
  };
}

/** @param {number} n @param {string} word */
const count = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/**
 * The first-run checklist (settings.md 4), from existing commands only.
 * @param {object} input
 * @param {{ host: string | null, runtime: string | null }} input.status `host.status`
 * @param {{ id: string, state: string }[]} input.plugins `plugin.list`
 * @param {{ name: string, declared_by: string[], present: boolean }[]} input.secrets `secret.list`
 * @param {{ last: string | null, warn: boolean }} input.backup `board.show` `backup`
 * @param {{ outlets: { outlet: string, mode: string }[] }} input.policy `policy.show`
 * @param {{ findings: Finding[] }} input.doctor `doctor.run`
 * @param {Date} [input.now]
 * @returns {SetupCheck[]}
 */
export function setupChecks(input) {
  /** @type {SetupCheck[]} */
  const rows = [
    pluginCheck("host", "Host", input.status.host, input.plugins),
    pluginCheck("runtime", "Runtime", input.status.runtime, input.plugins),
  ];
  for (const s of input.secrets) {
    rows.push({
      id: `secret:${s.name}`,
      label: s.declared_by[0] ?? s.name,
      state: s.present ? "ok" : "warn",
      text: `secret ${s.name} ${s.present ? "set" : "missing"}`,
      action: "secret",
    });
  }
  const last = input.backup.last;
  rows.push({
    id: "backup",
    label: "Backup",
    state: last && !input.backup.warn ? "ok" : "warn",
    text: last ? `last backup ${timeText(last, input.now)}` : "no backup yet",
    action: "backup",
  });
  const loose = input.policy.outlets.filter((o) => o.mode !== "ask");
  rows.push({
    id: "policy",
    label: "Send policy",
    state: "ok",
    text:
      loose.length === 0
        ? "every outlet is ask (you approve)."
        : `${loose.length} of ${input.policy.outlets.length} outlets ${loose.length === 1 ? "is" : "are"} not ask: ${loose.map((o) => o.outlet).join(", ")}.`,
    action: "policy",
  });
  const errors = input.doctor.findings.filter(
    (f) => f.severity === "error",
  ).length;
  const warns = input.doctor.findings.filter(
    (f) => f.severity === "warn",
  ).length;
  rows.push({
    id: "doctor",
    label: "Doctor",
    state: errors > 0 ? "error" : warns > 0 ? "warn" : "ok",
    text: `${count(errors, "error")}, ${count(warns, "warning")}`,
    action: "doctor",
  });
  return rows;
}

/** Done is enabled when no check is an error. @param {SetupCheck[]} rows */
export function canFinishSetup(rows) {
  return !rows.some((r) => r.state === "error");
}

/** The first load opens setup when any check is not ok. @param {SetupCheck[]} rows */
export function needsSetup(rows) {
  return rows.some((r) => r.state !== "ok");
}
