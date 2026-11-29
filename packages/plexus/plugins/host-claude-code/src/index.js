// host-claude-code plugin process (plugin/host.md 7).
import os from "node:os";
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(
  createPlugin({
    env: { ...process.env },
    homedir: os.homedir(),
  }),
);
