// Storage: retention and the size report (OP-1a).

import { readPlexus } from "../server/assembly.js";
import { RETENTION_ENTRY, runRetention } from "./retention.js";
import { runSizeReport, SIZE_REPORT_ENTRY } from "./size.js";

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
