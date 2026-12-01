// The core modules the tray uses (ux/tray.md section 9): server discovery,
// the secret store and its redactor, the loopback HTTP client, the login
// item and the dashboard's needs-you rules. Every import from the main
// package goes through this file.

export {
  itemKey,
  nextAlerts,
} from "../../../plexus/src/core/needs-you/index.js";
export {
  createRedactor,
  createSecretStore,
  USER_TOKEN,
} from "../../../plexus/src/core/secrets/index.js";
export {
  itemRoute,
  severity,
  sortItems,
} from "../../../plexus/src/dashboard/shell/assets/needs-you.js";
export { createLoginItem } from "../../../plexus/src/front/cli/client/login/index.js";
export { configDir, dataDir } from "../../../plexus/src/front/cli/folders.js";
export {
  findServer,
  httpJson,
} from "../../../plexus/src/front/cli/server.js";

/** @typedef {import("../../../plexus/src/dashboard/shell/assets/needs-you.js").NeedsYouItem} NeedsYouItem */
