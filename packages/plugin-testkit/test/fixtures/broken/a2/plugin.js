// A2: writes a line that is not a protocol message to stdout.
import { runRawPlugin } from "../../lib/raw-plugin.js";

process.stdout.write("hello from the plugin\n");
runRawPlugin();
