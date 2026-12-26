import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { onlyOn } from "../../plexus/test/helpers/platform.js";
import { resolveCommand } from "../src/command.js";
import { createContext } from "../src/context.js";

/** @param {import("node:test").TestContext} t */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "win1 "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** npm's shim for a package that ships an executable. @param {string} target */
const exeShim = (target) =>
  `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%dp0%\\${target}"   %*\r\n`;

test("plan:WIN-1-1 other platforms run the command as given", () => {
  assert.deepEqual(resolveCommand(["claude", "-p", "a&b"], {}, "linux"), {
    command: "claude",
    args: ["-p", "a&b"],
    windowsVerbatimArguments: false,
  });
});

onlyOn("win32", "plan:WIN-1-2 a name with no file is left as given", (t) => {
  const r = resolveCommand(["no-such-tool", "x"], { Path: tempDir(t) });
  assert.equal(r.command, "no-such-tool");
  assert.deepEqual(r.args, ["x"]);
});

onlyOn(
  "win32",
  "plan:WIN-1-3 an npm shim for an executable runs the executable, arguments intact",
  async (t) => {
    const dir = tempDir(t);
    fs.mkdirSync(path.join(dir, "pkg"));
    fs.copyFileSync(process.execPath, path.join(dir, "pkg", "tool.exe"));
    fs.writeFileSync(path.join(dir, "tool.cmd"), exeShim("pkg\\tool.exe"));
    const text = 'line one\nline "two" & echo no %PATH%';
    const print = "process.stdout.write(process.argv[1])";
    for (const name of ["tool", path.join(dir, "tool.cmd")]) {
      const r = await createContext({}).exec([name, "-e", print, text], {
        env: { Path: dir, PATH: dir },
      });
      assert.equal(r.exit, 0, r.stderr);
      assert.equal(r.stdout, text);
    }
  },
);

onlyOn("win32", "plan:WIN-1-4 any other .cmd runs through cmd.exe", (t) => {
  const dir = tempDir(t);
  fs.writeFileSync(path.join(dir, "tool.cmd"), "@echo off\r\necho hi\r\n");
  const r = resolveCommand(["tool", "a b"], { PATH: dir, ComSpec: "cmd.exe" });
  assert.equal(r.command, "cmd.exe");
  assert.equal(r.windowsVerbatimArguments, true);
  assert.equal(r.args[3], `""${path.join(dir, "tool.cmd")}" "a b""`);
});

onlyOn("win32", "plan:WIN-1-5 the first PATH folder wins", (t) => {
  const [a, b] = [tempDir(t), tempDir(t)];
  fs.writeFileSync(path.join(a, "tool.cmd"), "@echo off\r\n");
  fs.writeFileSync(path.join(b, "tool.exe"), "");
  const env = { Path: `${a};${b}`, ComSpec: "cmd.exe" };
  assert.equal(resolveCommand(["tool"], env).command, "cmd.exe");
});
