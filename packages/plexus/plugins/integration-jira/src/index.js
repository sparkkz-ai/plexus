// integration-jira plugin process (plugin/integration.md 6).
import { serve } from "plexus-plugin-sdk";
import { createPlugin } from "./plugin.js";

serve(createPlugin());
