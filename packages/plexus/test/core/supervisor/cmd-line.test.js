import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { cmdLine } from "../../../src/core/supervisor/cmd-line.js";
import { launchCommand } from "../../../src/core/supervisor/index.js";
import { onlyOn } from "../../helpers/platform.js";
import { FAKES, setup } from "./harness.js";

test("plan:FU-34-5 cmdLine quotes a path or argument with a space", () => {
  assert.equal(
    cmdLine("C:\\Program Files\\nodejs\\claude.cmd", ["--flag", "a b"]),
    '""C:\\Program Files\\nodejs\\claude.cmd" --flag "a b""',
  );
});

test("plan:FU-34-6 cmdLine doubles a double quote inside an argument", () => {
  assert.equal(cmdLine("x.cmd", ['say "hi"']), '"x.cmd "say ""hi""""');
});

test("plan:FU-34-7 launchCommand passes one verbatim command line after /c for a .cmd", () => {
  const def = {
    id: "p",
    interface: /** @type {"integration"} */ ("integration"),
    dir: "C:\\Program Files\\p",
    entry: { command: "run.cmd", args: ["a b"] },
  };
  const l = launchCommand(def, "win32", { ComSpec: "cmd.exe" });
  assert.equal(l.command, "cmd.exe");
  assert.equal(l.windowsVerbatimArguments, true);
  assert.equal(l.args.length, 4);
  assert.deepEqual(l.args.slice(0, 3), ["/d", "/s", "/c"]);
  assert.match(l.args[3], /^""C:.*run\.cmd" "a b""$/);
});

onlyOn(
  "win32",
  "plan:FU-34-8 the supervisor starts a .cmd plugin in a folder with a space",
  { timeout: 60000 },
  async (t) => {
    const dir = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "fu34-")),
      "plugin dir",
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "run.cmd"),
      `@"${process.execPath}" "${path.join(FAKES, "host-fake", "plugin.js")}" %*\r\n`,
    );
    const h = await setup(t, {
      plugins: [
        {
          id: "host-fake",
          interface: "host",
          dir,
          entry: { command: "run.cmd" },
        },
      ],
    });
    // Registered after setup's shutdown hook, so the plugin has stopped first.
    t.after(() =>
      fs.rmSync(path.dirname(dir), {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 100,
      }),
    );
    await h.drive(h.supervisor.start("host-fake"));
    assert.equal(h.supervisor.state("host-fake").state, "ready");
  },
);

test("plan:FU-34-10 cmdLine keeps an empty argument as an empty pair of quotes", () => {
  assert.equal(cmdLine("x.cmd", ["", "a"]), '"x.cmd "" a"');
});
