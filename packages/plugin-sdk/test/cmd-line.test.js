import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { onlyOn } from "../../plexus/test/helpers/platform.js";
import { cmdLine } from "../src/cmd-line.js";
import { createContext } from "../src/context.js";

test("plan:FU-34-1 cmdLine quotes a path or argument with a space", () => {
  assert.equal(
    cmdLine("C:\\Program Files\\nodejs\\claude.cmd", ["--flag", "a b"]),
    '""C:\\Program Files\\nodejs\\claude.cmd" --flag "a b""',
  );
});

test("plan:FU-34-2 cmdLine doubles a double quote inside an argument", () => {
  assert.equal(cmdLine("x.cmd", ['say "hi"']), '"x.cmd "say ""hi""""');
});

test("plan:FU-34-3 cmdLine leaves parts without whitespace or quotes bare", () => {
  assert.equal(cmdLine("x.cmd", ["a", "-b"]), '"x.cmd a -b"');
});

onlyOn(
  "win32",
  "plan:FU-34-4 ctx.exec runs a .cmd in a folder with a space and returns its output",
  async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "fu34-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, "a b");
    fs.mkdirSync(dir);
    const script = path.join(dir, "echo args.cmd");
    fs.writeFileSync(script, "@echo off\r\necho %~1\r\necho %~2\r\n");
    const live = createContext({});
    const r = await live.exec([script, "one two", "three four"]);
    assert.equal(r.exit, 0);
    assert.deepEqual(r.stdout.split(/\r?\n/).filter(Boolean), [
      "one two",
      "three four",
    ]);
  },
);

test("plan:FU-34-10 cmdLine keeps an empty argument as an empty pair of quotes", () => {
  assert.equal(cmdLine("x.cmd", ["", "a"]), '"x.cmd "" a"');
});
