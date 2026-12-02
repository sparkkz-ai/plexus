import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { onlyOn } from "../../plexus/test/helpers/platform.js";
import { runPackage } from "../src/index.js";
import { FAST, fixture } from "./helpers.js";

onlyOn(
  "win32",
  "plan:FU-34-9 the kit runs a .cmd plugin in a folder with a space",
  { timeout: 60000 },
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fu34-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, "a b");
    fs.cpSync(fixture("good-integration"), dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "run.cmd"),
      `@"${process.execPath}" "${path.join(dir, "plugin.js")}" %*\r\n`,
    );
    const yamlFile = path.join(dir, "plexus-extension.yaml");
    fs.writeFileSync(
      yamlFile,
      fs
        .readFileSync(yamlFile, "utf8")
        .replace("node: plugin.js", "command: run.cmd"),
    );
    const run = await runPackage(dir, { timeouts: FAST });
    assert.equal(run.plugins[0].interfaceResults?.I1?.status, "pass");
  },
);
