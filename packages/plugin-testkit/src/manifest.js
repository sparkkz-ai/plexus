// The manifest checks are the server's own, so the kit and an install agree.

import fs from "node:fs";

export {
  MANIFEST_FILE,
  validateManifest,
} from "../../plexus/src/core/packages/index.js";
export {
  configSchemaError,
  SESSION_IDENTITY_PREFIXES,
} from "../../plexus/src/core/packages/validate.js";

/** The running version: one version for all packages. */
export const KIT_VERSION = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;
