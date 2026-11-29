// integration-slack plugin process (plugin/integration.md 7). A skeleton,
// disabled until the user adds it to `plugins:` in plexus.yaml (plan PD8).
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(createPlugin({ now: () => Date.now() }));
