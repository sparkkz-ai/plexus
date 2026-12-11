// integration-confluence plugin process (plugin/integration.md 8).
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(createPlugin());
