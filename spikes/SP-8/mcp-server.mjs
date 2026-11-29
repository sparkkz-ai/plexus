import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// M3: The credential kind comes from token prefix. Refuse pxu_ token immediately.
const currentToken = process.env.PLEXUS_TOKEN || '';
if (currentToken.startsWith('pxu_')) {
  process.stderr.write('the user credential must not be given to an MCP server\n');
  process.exit(6);
}

const traceFile = process.env.PLEXUS_MCP_TRACE_FILE || null;
function trace(direction, data) {
  if (!traceFile) return;
  try {
    const entry = {
      time: new Date().toISOString(),
      direction,
      data,
      envToken: process.env.PLEXUS_TOKEN || null,
      pid: process.pid,
    };
    fs.appendFileSync(traceFile, JSON.stringify(entry) + '\n', 'utf8');
  } catch {
    // Ignore trace errors
  }
}

// Load registry.json
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const registryPath = path.resolve(__dirname, '../../spec/api/registry.json');
const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8'));

// T5: Resolve every $ref inline
function resolveRefs(schema, defs, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(item => resolveRefs(item, defs, seen));
  if (schema.$ref) {
    const ref = schema.$ref;
    if (!ref.startsWith('#/$defs/')) {
      throw new Error(`Unknown ref: ${ref}`);
    }
    const defName = ref.slice('#/$defs/'.length);
    const def = defs[defName];
    if (!def) {
      throw new Error(`Missing definition for $ref: ${ref}`);
    }
    const nextSeen = new Set(seen);
    nextSeen.add(defName);
    const resolved = resolveRefs(def, defs, nextSeen);
    const copy = { ...schema };
    delete copy.$ref;
    return { ...resolved, ...resolveRefs(copy, defs, seen) };
  }
  const result = {};
  for (const [k, v] of Object.entries(schema)) {
    result[k] = resolveRefs(v, defs, seen);
  }
  return result;
}

// Credential kind determination
function getCredentialKind() {
  const token = process.env.PLEXUS_TOKEN || '';
  if (token.startsWith('pxu_')) {
    process.stderr.write('the user credential must not be given to an MCP server\n');
    process.exit(6);
  }
  if (token.startsWith('pxr_')) return 'reviewer';
  return 'agent'; // default or pxa_
}

// Build tool list per credential
function buildTools(kind) {
  const tools = [];
  for (const cmd of registry.commands) {
    if (!cmd.transport || !cmd.transport.includes('mcp')) continue;
    if (!cmd.callers || !cmd.callers.includes(kind)) continue;

    // T3: Tool name plexus_<command> with . replaced by _
    const name = `plexus_${cmd.name.replace(/\./g, '_')}`;

    // T4: description: summary, Effect: <effect>., notes if any
    const description = `${cmd.summary}\nEffect: ${cmd.effect}.${cmd.notes ? `\n${cmd.notes}` : ''}`;

    // T5: inputSchema: args with every $ref resolved inline
    const inputSchema = resolveRefs(cmd.args, registry.$defs);

    // T7: annotations
    const annotations = {
      readOnlyHint: cmd.effect === 'read',
      idempotentHint: cmd.idempotent === 'yes' || cmd.idempotent === 'keyed',
      destructiveHint: false,
      openWorldHint: cmd.name === 'outbox.approve' || cmd.name === 'outbox.approveFromChat' || cmd.name === 'outbox.submit',
    };

    tools.push({
      name,
      description,
      inputSchema,
      annotations,
    });
  }
  return tools;
}

// Stdio JSON-RPC handler (M1)
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

function send(msg) {
  const line = JSON.stringify(msg);
  trace('out', msg);
  process.stdout.write(line + '\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  trace('in', trimmed);

  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch (err) {
    send({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: `Parse error: ${err.message}` },
    });
    return;
  }

  const { id, method, params } = msg;

  // Notifications (no id)
  if (id === undefined || id === null) {
    if (method === 'notifications/initialized' || method === 'initialized') {
      trace('notification', { method });
    }
    return;
  }

  // Requests
  if (method === 'initialize') {
    const clientProtocol = params?.protocolVersion || '2024-11-05';
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: clientProtocol,
        capabilities: {
          tools: {},
        },
        serverInfo: {
          name: 'plexus',
          version: '1.0.0',
        },
      },
    });
    return;
  }

  if (method === 'ping') {
    send({
      jsonrpc: '2.0',
      id,
      result: {},
    });
    return;
  }

  if (method === 'tools/list') {
    const kind = getCredentialKind();
    const tools = buildTools(kind);
    send({
      jsonrpc: '2.0',
      id,
      result: { tools },
    });
    return;
  }

  if (method === 'tools/call') {
    const kind = getCredentialKind();
    const toolName = params?.name;
    const args = params?.arguments || {};
    const tools = buildTools(kind);
    const tool = tools.find(t => t.name === toolName);

    if (!tool) {
      send({
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown tool: ${toolName}` },
      });
      return;
    }

    // Diagnostic handling for whoami & board_show, echo back PLEXUS_TOKEN
    const diagnosticPayload = {
      tool: toolName,
      token: process.env.PLEXUS_TOKEN || null,
      credentialKind: kind,
      receivedArguments: args,
      timestamp: new Date().toISOString(),
    };

    if (args.__simulateError) {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ code: 'invalid', message: 'Simulated error' }) }],
          isError: true,
        },
      });
      return;
    }

    send({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: JSON.stringify(diagnosticPayload) }],
        isError: false,
      },
    });
    return;
  }

  // Unknown method
  send({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
});
