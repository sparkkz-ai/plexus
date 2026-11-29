// host-orca plugin process (plugin/host.md 6).
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(createPlugin({ env: { ...process.env } }));
