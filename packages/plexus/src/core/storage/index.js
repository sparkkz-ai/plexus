// Storage: retention and the size report (OP-1a); backup and history
// compaction (OP-1b).

import { readPlexus } from "../assembler/assembly.js";
import { createBackup, createPickFolder } from "./backup.js";
import { createCompaction } from "./compact.js";
import { RETENTION_ENTRY, runRetention } from "./retention.js";
import { runSizeReport, SIZE_REPORT_ENTRY } from "./size.js";

export {
  backupStamp,
  fileSha256,
  listFiles,
  withRetry,
} from "./backup.js";
export { createGitRun } from "./git-run.js";
export { createMaintenance, MAINTENANCE_MESSAGE } from "./maintenance.js";

/** The commands `createBackupHandlers` answers. */
export const BACKUP_COMMANDS = Object.freeze([
  "backup.create",
  "backup.pickFolder",
  "storage.compactHistory",
]);

/**
 * The `backup.create`, `backup.pickFolder` and `storage.compactHistory`
 * handlers.
 * @param {import("./backup.js").StorageDeps} deps
 */
export function createBackupHandlers(deps) {
  return {
    "backup.create": createBackup(deps),
    "backup.pickFolder": createPickFolder(deps),
    "storage.compactHistory": createCompaction(deps),
  };
}

export {
  attachmentFolders,
  RETENTION_ENTRY,
  runRetention,
} from "./retention.js";
export {
  createStorageHandlers,
  measureSize,
  runSizeReport,
  SIZE_FIX,
  SIZE_REPORT_ENTRY,
  STORAGE_COMMANDS,
  sizeFinding,
  thresholdOf,
} from "./size.js";

/**
 * The scheduler jobs `core:retention` and `core:size-report`. Retention reads
 * its limits from `plexus.yaml` at each run, and `deps.cacheDir` then too.
 * @param {import("./retention.js").RetentionDeps} deps
 * @returns {Record<string, import("../scheduler/runner.js").Job>}
 */
export function storageJobs(deps) {
  return {
    [RETENTION_ENTRY]: async (run) => {
      const plexus = await readPlexus(run.ctx.configDir);
      await runRetention(deps, run.writePath, plexus.retention);
    },
    [SIZE_REPORT_ENTRY]: async () => {
      await runSizeReport(deps);
    },
  };
}
