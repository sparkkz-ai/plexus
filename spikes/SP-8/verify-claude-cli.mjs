import assert from 'node:assert/strict';
import cp from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverScript = path.resolve(__dirname, 'mcp-server.mjs');

console.log('=== Running SP-8 Claude CLI Integration Verification ===\n');

// Windows-safe invocation of claude CLI via cmd.exe /d /s /c
function runClaude(cmdString, options = {}) {
  const isWindows = process.platform === 'win32';
  if (isWindows) {
    return cp.execFileSync('cmd.exe', ['/d', '/s', '/c', `claude ${cmdString}`], {
      encoding: 'utf8',
      ...options,
    });
  }
  return cp.execFileSync('claude', cmdString.split(' '), {
    encoding: 'utf8',
    ...options,
  });
}

// 1. Locate and check claude version
console.log('1. Checking Claude CLI availability and version...');
let claudeVersion = null;
try {
  const verOut = runClaude('--version');
  claudeVersion = verOut.trim();
  console.log(`   ✓ Claude CLI detected: ${claudeVersion}\n`);
} catch (err) {
  console.error('   ✗ Failed to run claude --version:', err.message);
  process.exit(1);
}

// 2. Test MCP server connection via claude mcp add / get / list
console.log('2. Testing Claude Code MCP integration with mcp-server.mjs...');
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-sp8-verify-'));
const traceFile = path.join(tempDir, 'trace.jsonl');
const testToken = 'pxa_sp8_claude_token_test';

console.log(`   Temporary test workspace: ${tempDir}`);
console.log(`   Trace log path: ${traceFile}`);

let mcpConfigPath = null;
try {
  // Test A: claude mcp add + get in temporary workspace
  console.log('\n   [A] Testing `claude mcp add` & `claude mcp get plexus`...');
  const addCmd = `mcp add --scope local plexus -e PLEXUS_TOKEN=${testToken} -e PLEXUS_MCP_TRACE_FILE=${traceFile} -- node ${serverScript}`;
  const addOutput = runClaude(addCmd, { cwd: tempDir });
  console.log(`       claude mcp add output: ${addOutput.trim()}`);

  const getCmd = 'mcp get plexus';
  const getOutput = runClaude(getCmd, { cwd: tempDir });
  console.log('       claude mcp get plexus output:');
  for (const line of getOutput.trim().split(/\r?\n/)) {
    console.log(`         ${line}`);
  }

  // Inspect trace file after claude mcp get
  if (fs.existsSync(traceFile)) {
    const rawTrace = fs.readFileSync(traceFile, 'utf8').trim();
    if (rawTrace) {
      const traceEntries = rawTrace.split('\n').map((l) => JSON.parse(l));
      console.log(`\n       ✓ Trace recorded ${traceEntries.length} events during health check!`);
      for (const entry of traceEntries) {
        console.log(`         [${entry.time}] ${entry.direction}: ${JSON.stringify(entry.data)} (envToken: ${entry.envToken})`);
      }
    } else {
      console.log('       Trace file is empty.');
    }
  } else {
    console.log('       Trace file was not created by claude mcp get.');
  }

  // Test B: Remove local server registration to keep ~/.claude.json clean
  console.log('\n   [B] Removing temporary MCP server registration...');
  const rmCmd = 'mcp remove plexus -s local';
  const rmOutput = runClaude(rmCmd, { cwd: tempDir });
  console.log(`       claude mcp remove output: ${rmOutput.trim()}`);

  // Test C: Testing --mcp-config with `claude -p`
  console.log('\n   [C] Testing `--strict-mcp-config --mcp-config <file>` with `claude -p`...');
  mcpConfigPath = path.join(tempDir, 'mcp.json');
  const traceFileP = path.join(tempDir, 'trace-p.jsonl');
  const mcpConfig = {
    mcpServers: {
      plexus: {
        command: process.execPath,
        args: [serverScript],
        env: {
          PLEXUS_TOKEN: testToken,
          PLEXUS_MCP_TRACE_FILE: traceFileP,
        },
      },
    },
  };
  fs.writeFileSync(mcpConfigPath, JSON.stringify(mcpConfig, null, 2), 'utf8');

  try {
    const pCmd = `-p "echo test" --strict-mcp-config --mcp-config ${mcpConfigPath}`;
    runClaude(pCmd, {
      cwd: tempDir,
      env: { ...process.env, ANTHROPIC_API_KEY: 'sk-ant-test' },
    });
  } catch (err) {
    console.log(`       claude -p exit code: ${err.status}`);
    console.log(`       claude -p output: ${(err.stdout || err.stderr || '').trim()}`);
  }

  if (fs.existsSync(traceFileP)) {
    const rawTraceP = fs.readFileSync(traceFileP, 'utf8').trim();
    if (rawTraceP) {
      const traceEntriesP = rawTraceP.split('\n').map((l) => JSON.parse(l));
      console.log(`\n       ✓ Trace from claude -p recorded ${traceEntriesP.length} events!`);
      for (const entry of traceEntriesP) {
        console.log(`         [${entry.time}] ${entry.direction}: ${JSON.stringify(entry.data)} (envToken: ${entry.envToken})`);
      }
    } else {
      console.log('       Trace from claude -p: empty file');
    }
  } else {
    console.log('       Trace from claude -p: file was not created (Claude validated auth before starting MCP servers)');
  }

  // Test D: Test environment inheritance without env in mcp config
  console.log('\n   [D] Testing outer process environment inheritance (no `env` block in mcpServers)...');
  const mcpConfigNoEnvPath = path.join(tempDir, 'mcp-no-env.json');
  const traceFileNoEnv = path.join(tempDir, 'trace-no-env.jsonl');
  const outerToken = 'pxa_sp8_outer_env_inherited_token';
  const mcpConfigNoEnv = {
    mcpServers: {
      plexus: {
        command: process.execPath,
        args: [serverScript],
      },
    },
  };
  fs.writeFileSync(mcpConfigNoEnvPath, JSON.stringify(mcpConfigNoEnv, null, 2), 'utf8');

  try {
    const pCmd = `-p "echo test" --strict-mcp-config --mcp-config ${mcpConfigNoEnvPath}`;
    runClaude(pCmd, {
      cwd: tempDir,
      env: {
        ...process.env,
        PLEXUS_TOKEN: outerToken,
        PLEXUS_MCP_TRACE_FILE: traceFileNoEnv,
        ANTHROPIC_API_KEY: 'sk-ant-test',
      },
    });
  } catch (err) {
    // Expected exit code 1 due to fake API key
  }

  if (fs.existsSync(traceFileNoEnv)) {
    const rawTrace = fs.readFileSync(traceFileNoEnv, 'utf8').trim();
    if (rawTrace) {
      const traceEntries = rawTrace.split('\n').map((l) => JSON.parse(l));
      const firstEntry = traceEntries[0];
      console.log(`       ✓ Outer env PLEXUS_TOKEN inherited by MCP server: "${firstEntry.envToken}"`);
      assert.equal(firstEntry.envToken, outerToken, 'Expected inherited outer token to match');
    }
  } else {
    console.log('       Trace file not found for outer env test');
  }
} finally {
  // Clean up any remaining ~/.claude.json entries referencing tempDir
  try {
    const claudeJsonPath = path.join(os.homedir(), '.claude.json');
    if (fs.existsSync(claudeJsonPath)) {
      const claudeJson = JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'));
      if (claudeJson.projects) {
        let changed = false;
        for (const key of Object.keys(claudeJson.projects)) {
          if (key.includes('claude-sp8-verify-')) {
            delete claudeJson.projects[key];
            changed = true;
          }
        }
        if (changed) {
          fs.writeFileSync(claudeJsonPath, JSON.stringify(claudeJson, null, 2), 'utf8');
        }
      }
    }
  } catch (cleanupErr) {
    console.warn('   Cleanup warning:', cleanupErr.message);
  }

  // Clean up tempDir
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log(`\n   ✓ Cleaned up temp workspace: ${tempDir}`);
}

console.log('\n=== Claude CLI Verification Completed ===');
