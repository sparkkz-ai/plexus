#!/usr/bin/env node
// Runs the contract kit (contract-tests.md section 1) and prints the node:test
// TAP stream. Exit code 0 only when every test passes.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cli = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "src",
  "cli.js",
);
// Inside another node:test run this variable would redirect our report to
// that run instead of stdout.
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const child = spawn(
  process.execPath,
  ["--test-reporter=tap", cli, ...process.argv.slice(2)],
  { stdio: "inherit", env },
);
child.on("exit", (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0);
});
