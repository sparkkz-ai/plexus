import assert from 'node:assert/strict';
import cp from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverScript = path.resolve(__dirname, 'mcp-server.mjs');

console.log('=== Running SP-8 Protocol Verification ===\n');

// 1. Verify pxu_ token refusal (exit 6 and exact stderr)
console.log('1. Testing pxu_ refusal per M3...');
{
  const res = cp.spawnSync(process.execPath, [serverScript], {
    env: { ...process.env, PLEXUS_TOKEN: 'pxu_forbidden_user_token' },
    encoding: 'utf8',
  });

  assert.equal(res.status, 6, `Expected exit status 6, got ${res.status}`);
  assert.equal(
    res.stderr.trim(),
    'the user credential must not be given to an MCP server',
    `Unexpected stderr: ${res.stderr}`
  );
  console.log('   ✓ pxu_ refused with exit 6 and exact stderr message\n');
}

// Helper to interact with MCP server over stdio
async function runMcpSession(token, requests) {
  const child = cp.spawn(process.execPath, [serverScript], {
    env: { ...process.env, PLEXUS_TOKEN: token },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const responses = [];
  const rawLines = [];
  const rl = readline.createInterface({ input: child.stdout });

  rl.on('line', (line) => {
    rawLines.push(line);
    try {
      responses.push(JSON.parse(line));
    } catch (err) {
      console.error('Failed to parse line:', line, err);
    }
  });

  for (const req of requests) {
    child.stdin.write(JSON.stringify(req) + '\n');
  }
  child.stdin.end();

  const exitCode = await new Promise((resolve) => child.on('exit', resolve));
  return { responses, rawLines, exitCode };
}

// 2. Verify pxa_ (agent) session: tools/list count, schemas, refs, call round-trip
console.log('2. Testing pxa_ (agent) session...');
{
  const token = 'pxa_sp8_agent_token_12345';
  const requests = [
    {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'verify-harness', version: '1.0.0' },
      },
    },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'plexus_board_show',
        arguments: { label: 'project:build' },
      },
    },
    {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'plexus_board_show',
        arguments: { __simulateError: true },
      },
    },
  ];

  const { responses, rawLines, exitCode } = await runMcpSession(token, requests);
  assert.equal(exitCode, 0, `Server exited with non-zero code: ${exitCode}`);

  // Check initialize response
  const initResp = responses.find((r) => r.id === 1);
  assert.ok(initResp, 'Missing initialize response');
  assert.equal(initResp.result.serverInfo.name, 'plexus');
  assert.equal(initResp.result.protocolVersion, '2024-11-05');
  assert.ok(initResp.result.capabilities.tools, 'Missing tools capability');
  console.log('   ✓ initialize responded with serverInfo and capabilities');

  // Check tools/list response
  const listResp = responses.find((r) => r.id === 2);
  assert.ok(listResp, 'Missing tools/list response');
  const tools = listResp.result.tools;
  assert.equal(tools.length, 65, `Expected 65 agent tools, got ${tools.length}`);

  const rawListLine = rawLines[1]; // 2nd response line
  const listByteLength = Buffer.byteLength(rawListLine, 'utf8');
  console.log(`   ✓ agent tools/list count: ${tools.length}`);
  console.log(`   ✓ agent tools/list serialized payload size: ${listByteLength} bytes (~${(listByteLength / 1024).toFixed(2)} KB)`);

  // Check tool name and schema rules (T3, T4, T5, T7)
  const nameRegex = /^[a-zA-Z0-9_]+$/;
  for (const tool of tools) {
    assert.ok(tool.name.startsWith('plexus_'), `Tool name must start with plexus_: ${tool.name}`);
    assert.ok(tool.name.length < 64, `Tool name >= 64 chars: ${tool.name}`);
    assert.match(tool.name, nameRegex, `Tool name violates regex: ${tool.name}`);

    // Check description format (T4)
    assert.ok(tool.description.includes('\nEffect: '), `Missing Effect line in description: ${tool.description}`);

    // Check inputSchema (T5) has no remaining $ref
    const schemaStr = JSON.stringify(tool.inputSchema);
    assert.ok(!schemaStr.includes('"$ref"'), `Schema contains unresolved $ref: ${tool.name}`);

    // Check annotations (T7)
    assert.ok(typeof tool.annotations.readOnlyHint === 'boolean');
    assert.ok(typeof tool.annotations.idempotentHint === 'boolean');
    assert.equal(tool.annotations.destructiveHint, false);
    assert.ok(typeof tool.annotations.openWorldHint === 'boolean');
  }
  console.log('   ✓ all 65 agent tool names <64 chars, valid regex, zero unresolved $refs, valid annotations');

  // Check tools/call round-trip reading PLEXUS_TOKEN
  const callResp = responses.find((r) => r.id === 3);
  assert.ok(callResp, 'Missing tools/call response');
  assert.equal(callResp.result.isError, false);
  const callContent = JSON.parse(callResp.result.content[0].text);
  assert.equal(callContent.token, token, `Token did not match: ${callContent.token}`);
  assert.equal(callContent.credentialKind, 'agent');
  assert.equal(callContent.receivedArguments.label, 'project:build');
  console.log('   ✓ tools/call round-trip verified, PLEXUS_TOKEN correctly read from env');

  // Check error handling
  const errResp = responses.find((r) => r.id === 4);
  assert.ok(errResp, 'Missing error response');
  assert.equal(errResp.result.isError, true);
  console.log('   ✓ tools/call error handling (isError: true) verified\n');
}

// 3. Verify pxr_ (reviewer) session: filtered tools/list count
console.log('3. Testing pxr_ (reviewer) session...');
{
  const token = 'pxr_sp8_reviewer_token_67890';
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } },
    { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
    {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'plexus_board_show',
        arguments: {},
      },
    },
  ];

  const { responses, rawLines, exitCode } = await runMcpSession(token, requests);
  assert.equal(exitCode, 0, `Server exited with non-zero code: ${exitCode}`);

  const listResp = responses.find((r) => r.id === 2);
  assert.ok(listResp, 'Missing reviewer tools/list response');
  const reviewerTools = listResp.result.tools;
  assert.equal(reviewerTools.length, 33, `Expected 33 reviewer tools, got ${reviewerTools.length}`);

  const rawListLine = rawLines[1];
  const listByteLength = Buffer.byteLength(rawListLine, 'utf8');
  console.log(`   ✓ reviewer tools/list count: ${reviewerTools.length}`);
  console.log(`   ✓ reviewer tools/list serialized payload size: ${listByteLength} bytes (~${(listByteLength / 1024).toFixed(2)} KB)`);

  const callResp = responses.find((r) => r.id === 3);
  const callContent = JSON.parse(callResp.result.content[0].text);
  assert.equal(callContent.token, token);
  assert.equal(callContent.credentialKind, 'reviewer');
  console.log('   ✓ reviewer tools/call verified with credentialKind: reviewer\n');
}

console.log('=== All SP-8 Protocol Verification checks PASSED ===');
