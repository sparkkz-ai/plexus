import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "../../..");
const expectedNotice = `Plexus
Copyright 2026 The Plexus Contributors

This product includes software developed by The Plexus Contributors (https://github.com/sparkkz-ai/plexus).
`;

function readFile(relativePath) {
  return fs.readFileSync(path.join(repositoryRoot, relativePath), "utf8");
}

function assertPureLf(contents, filename) {
  assert.equal(
    contents.includes("\r"),
    false,
    `${filename} must use LF line endings`,
  );
  assert.equal(
    contents.endsWith("\n"),
    true,
    `${filename} must end with a newline`,
  );
}

function workflowCheck(workflow) {
  const lines = workflow.split("\n");
  const stepIndex = lines.findIndex(
    (line) => line.trim() === "- name: Verify DCO sign-offs",
  );
  assert.notEqual(
    stepIndex,
    -1,
    "workflow must include the DCO verification step",
  );
  const runIndex = lines.findIndex(
    (line, index) => index > stepIndex && line === "        run: |",
  );
  assert.notEqual(
    runIndex,
    -1,
    "DCO verification step must use an inline Node script",
  );

  const scriptLines = [];
  for (const line of lines.slice(runIndex + 1)) {
    if (line.length > 0 && !line.startsWith("          ")) break;
    scriptLines.push(line.length > 0 ? line.slice(10) : "");
  }
  return scriptLines.join("\n");
}

function runGit(directory, globalConfig, args, extraEnv = {}) {
  return execFileSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: globalConfig,
      GIT_CONFIG_NOSYSTEM: "1",
      ...extraEnv,
    },
  }).trim();
}

function invokeDco(script, directory, globalConfig, baseSha, headSha) {
  const scriptPath = path.join(path.dirname(directory), "dco-check.sh");
  fs.writeFileSync(scriptPath, script);
  try {
    return execFileSync(process.execPath, [scriptPath], {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        BASE_SHA: baseSha,
        GIT_CONFIG_GLOBAL: globalConfig,
        GIT_CONFIG_NOSYSTEM: "1",
        HEAD_SHA: headSha,
      },
    });
  } finally {
    fs.rmSync(scriptPath, { force: true });
  }
}

function checkDco(script, directory, globalConfig, baseSha, headSha) {
  try {
    return {
      output: invokeDco(script, directory, globalConfig, baseSha, headSha),
      status: 0,
    };
  } catch (error) {
    /** @type {{ status?: number, stdout?: string | Buffer, stderr?: string | Buffer }} */
    const executionError = error;
    return {
      output: `${executionError.stdout ?? ""}${executionError.stderr ?? ""}`,
      status: executionError.status ?? 1,
    };
  }
}

test("behaviour:OS1-LICENSE preserves the Apache-2.0 licence with pure LF endings", () => {
  const license = readFile("LICENSE");
  assertPureLf(license, "LICENSE");
  assert.match(
    license,
    /\n {33}Apache License\n\s+Version 2\.0, January 2004\n/,
  );
  assert.match(license, /http:\/\/www\.apache\.org\/licenses\/LICENSE-2\.0/);
});

test("behaviour:OS1-NOTICE contains the project attribution", () => {
  const notice = readFile("NOTICE");
  assertPureLf(notice, "NOTICE");
  assert.equal(notice, expectedNotice);
});

test("ci:OS1-DCO declares the required pull request workflow and check job", () => {
  const workflow = readFile(".github/workflows/dco.yml");
  assertPureLf(workflow, ".github/workflows/dco.yml");
  assert.match(workflow, /^name: dco$/m);
  assert.match(
    workflow,
    /^ {2}pull_request:\n {4}types: \[opened, synchronize, reopened\]$/m,
  );
  assert.match(
    workflow,
    /^ {2}dco:\n {4}name: dco\n {4}runs-on: ubuntu-latest$/m,
  );
  assert.match(
    workflow,
    /uses: actions\/checkout@v4\n {8}with:\n {10}fetch-depth: 0/,
  );
  assert.match(
    workflow,
    /uses: actions\/setup-node@v4\n {8}with:\n {10}node-version: '22'/,
  );
  assert.match(workflow, /^ {8}shell: node \{0\}$/m);
});

test("ci:OS1-DCO-enforcement accepts signed commits and rejects unsigned commits", (context) => {
  const workflow = readFile(".github/workflows/dco.yml");
  const script = workflowCheck(workflow);
  assert.equal(
    script.includes("/^Signed-off-by:\\s+\\S.*<[^>\\s]+@[^>\\s]+>\\s*$/m"),
    true,
  );

  const tempDirectory = fs.mkdtempSync(path.join(os.tmpdir(), "px-os1-"));
  context.after(() => {
    fs.rmSync(tempDirectory, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100,
    });
  });

  const repository = path.join(tempDirectory, "repository");
  const globalConfig = path.join(tempDirectory, "empty-global-config");
  fs.mkdirSync(repository);
  fs.writeFileSync(globalConfig, "");

  runGit(repository, globalConfig, ["init", "--quiet"]);
  runGit(repository, globalConfig, ["config", "user.name", "OS-1 Test"]);
  runGit(repository, globalConfig, [
    "config",
    "user.email",
    "os1-test@example.com",
  ]);
  fs.writeFileSync(path.join(repository, "file.txt"), "base\n");
  runGit(repository, globalConfig, ["add", "file.txt"]);
  runGit(repository, globalConfig, ["commit", "--quiet", "-m", "Base commit"]);
  const baseSha = runGit(repository, globalConfig, ["rev-parse", "HEAD"]);

  fs.writeFileSync(path.join(repository, "file.txt"), "signed\n");
  runGit(repository, globalConfig, ["add", "file.txt"]);
  runGit(repository, globalConfig, [
    "commit",
    "--quiet",
    "-m",
    "Signed test commit",
    "-m",
    "Signed-off-by: OS-1 Test <os1-test@example.com>",
  ]);
  const signedSha = runGit(repository, globalConfig, ["rev-parse", "HEAD"]);
  const signedResult = checkDco(
    script,
    repository,
    globalConfig,
    baseSha,
    signedSha,
  );
  assert.equal(signedResult.status, 0);

  fs.writeFileSync(path.join(repository, "file.txt"), "unsigned\n");
  runGit(repository, globalConfig, ["add", "file.txt"]);
  runGit(repository, globalConfig, [
    "commit",
    "--quiet",
    "-m",
    "Unsigned test commit",
  ]);
  const unsignedSha = runGit(repository, globalConfig, ["rev-parse", "HEAD"]);
  const unsignedResult = checkDco(
    script,
    repository,
    globalConfig,
    signedSha,
    unsignedSha,
  );
  assert.notEqual(unsignedResult.status, 0);
  assert.match(unsignedResult.output, new RegExp(unsignedSha));
  assert.match(unsignedResult.output, /Unsigned test commit/);
});
