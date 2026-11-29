// P1: describe reports an id other than the manifest's.
import { runRawPlugin } from "../../lib/raw-plugin.js";

runRawPlugin({ describe: { id: "integration-someone-else" } });
