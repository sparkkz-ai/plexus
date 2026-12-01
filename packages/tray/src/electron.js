// The packaged app's entry (`main` in package.json). The wiring is in app.js.

import electron from "electron";
import { run } from "./app.js";

run({ electron }).catch((err) => {
  process.stderr.write(`tray: ${err instanceof Error ? err.stack : err}\n`);
  electron.app.exit(1);
});
