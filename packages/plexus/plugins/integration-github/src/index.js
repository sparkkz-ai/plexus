// integration-github plugin process (plugin/integration.md 5).
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(createPlugin({ now: () => Date.now() }));
