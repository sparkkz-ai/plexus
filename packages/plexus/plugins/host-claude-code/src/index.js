// host-claude-code plugin process (plugin/host.md 7).
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(
  createPlugin({
    env: { ...process.env },
    homedir: os.homedir(),
    packageDir: path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      "..",
    ),
  }),
);
