import cp from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

/**
 * Resolves the native Claude Code binary without invoking a shell wrapper (.cmd).
 * @returns {{ available: boolean, binPath: string | null, version: string | null, reason?: string }}
 */
export function resolveClaudeBinary() {
  const candidates = [];
  if (process.env.CLAUDE_BIN) {
    candidates.push(process.env.CLAUDE_BIN);
  }
  if (process.platform === 'win32') {
    if (process.env.APPDATA) {
      candidates.push(
        path.join(
          process.env.APPDATA,
          'npm',
          'node_modules',
          '@anthropic-ai',
          'claude-code',
          'bin',
          'claude.exe',
        ),
      );
    }
    if (process.env.USERPROFILE) {
      candidates.push(path.join(process.env.USERPROFILE, '.local', 'bin', 'claude.exe'));
    }
    try {
      const whereOut = cp
        .execFileSync('where.exe', ['claude.exe'], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        })
        .trim();
      for (const line of whereOut.split(/\r?\n/)) {
        if (line.trim()) candidates.push(line.trim());
      }
    } catch {
      // ignore
    }
  } else {
    candidates.push('claude');
    candidates.push(path.join(os.homedir(), '.local', 'bin', 'claude'));
  }

  for (const binPath of candidates) {
    try {
      if (binPath !== 'claude' && !fs.existsSync(binPath)) continue;
      const ver = cp
        .execFileSync(binPath, ['--version'], {
          encoding: 'utf8',
          timeout: 10000,
          windowsHide: true,
        })
        .trim();
      if (ver) {
        return { available: true, binPath, version: ver };
      }
    } catch {
      // try next candidate
    }
  }
  return { available: false, binPath: null, version: null, reason: 'Claude Code CLI not found' };
}

/**
 * Parses stdout of `claude --bg [--name <name>] ...`:
 * `backgrounded · ef74c906 · my-worker\n...`
 * @param {string} stdout
 * @returns {{ id: string, name: string | null } | null}
 */
export function parseBgSpawnOutput(stdout) {
  if (typeof stdout !== 'string') return null;
  const match = /^backgrounded\s+·\s+([0-9a-f]{6,12})(?:\s+·\s+([^\r\n]+))?/m.exec(stdout);
  if (!match) return null;
  return {
    id: match[1],
    name: match[2] ? match[2].trim() : null,
  };
}

/**
 * Canonicalizes `messagingSocketPath` the same way Claude Code 2.1.312's `uds-auth` derives key filenames.
 * @param {string} socketPath
 * @param {string} [platform]
 * @returns {string}
 */
export function canonicalizeMessagingSocketPath(socketPath, platform = process.platform) {
  if (platform === 'win32') {
    const pipeMatch = /^[\\/]{2}[.?][\\/]pipe[\\/](.+)$/i.exec(socketPath);
    if (pipeMatch) {
      return `\\\\.\\pipe\\${pipeMatch[1].replace(/\//g, '\\').toLowerCase()}`;
    }
  }
  return path.posix.resolve(socketPath.replace(/\\/g, '/'));
}

/**
 * Derives `~/.claude/sessions/<pid>.<sha256>.key` filename for a session's `messagingSocketPath`.
 * @param {number} pid
 * @param {string} socketPath
 * @param {string} [platform]
 * @returns {string}
 */
export function derivePeerKeyFilename(pid, socketPath, platform = process.platform) {
  const canonical = canonicalizeMessagingSocketPath(socketPath, platform);
  const digest = crypto.createHash('sha256').update(canonical).digest('hex');
  return `${pid}.${digest}.key`;
}

/**
 * Formats an absolute folder + relative glob into Claude Code's root-anchored `//` rule syntax.
 * - POSIX `/Users/alice/data` + `.plexus/agent.token` -> `//Users/alice/data/.plexus/agent.token`
 * - Win32 `C:\Users\alice\data` + `.plexus/agent.token` -> `//c/Users/alice/data/.plexus/agent.token`
 *   (avoids `//C:/...`, which Claude Code slices to invalid `/C:/...`).
 * @param {string} absFolder
 * @param {string} relGlob
 * @param {string} [platform]
 * @returns {string}
 */
export function toClaudeRulePath(absFolder, relGlob, platform = process.platform) {
  const normFolder = absFolder.replace(/\\/g, '/').replace(/\/+$/, '');
  const cleanGlob = relGlob.replace(/^\/+/, '');
  const joined = cleanGlob ? `${normFolder}/${cleanGlob}` : normFolder;
  const driveMatch = /^([A-Za-z]):\/(.*)$/.exec(joined);
  if (platform === 'win32' && driveMatch) {
    return `//${driveMatch[1].toLowerCase()}/${driveMatch[2]}`;
  }
  if (joined.startsWith('/')) {
    return `/${joined}`;
  }
  if (driveMatch) {
    return `//${driveMatch[1].toLowerCase()}/${driveMatch[2]}`;
  }
  return `//${joined}`;
}

/**
 * Matches a `~/.claude/sessions/*.json` record by `ref.id` (supporting both 8-hex `jobId` from `--bg`
 * and full UUID `sessionId` from foreground `whoami`).
 * @param {Array<Record<string, any>>} records
 * @param {string} refId
 */
export function findSessionRecordByRefId(records, refId) {
  for (const rec of records) {
    if (rec && (rec.jobId === refId || rec.sessionId === refId)) {
      return rec;
    }
  }
  return null;
}

/**
 * Maps an entry from `claude agents [--all] --json` to Plexus host `liveness`.
 * @param {Record<string, any>} entry
 * @returns {'running' | 'idle' | 'exited'}
 */
export function mapAgentEntryLiveness(entry) {
  if (
    entry.state === 'stopped' ||
    entry.state === 'done' ||
    entry.state === 'failed' ||
    entry.state === 'exited'
  ) {
    return 'exited';
  }
  if (entry.status === 'busy') return 'running';
  if (entry.status === 'idle') return 'idle';
  return 'exited';
}

/**
 * Sends a peer wake-up frame over a Claude Code session's `messagingSocketPath`
 * (Windows named pipe `\\.\pipe\LOCAL\cc-msg-*` or POSIX Unix domain socket `.sock`).
 * @param {string} socketPath
 * @param {string | undefined} peerToken
 * @param {string} text
 * @returns {Promise<{ ok: boolean }>}
 */
export function sendWakeToSessionSocket(socketPath, peerToken, text) {
  return new Promise((resolve, reject) => {
    const client = net.connect(socketPath, () => {
      const frames = [];
      if (peerToken) {
        frames.push(JSON.stringify({ type: 'auth', token: peerToken }));
      }
      frames.push(JSON.stringify({ type: 'user', message: { role: 'user', content: text } }));
      client.write(`${frames.join('\n')}\n`);
      client.end();
    });
    client.on('close', () => resolve({ ok: true }));
    client.on('error', reject);
  });
}

/**
 * Creates a strictly isolated temporary `HOME` + `CLAUDE_CONFIG_DIR` environment
 * and cleans up any spawned background workers/daemons on teardown.
 * @param {string} prefix
 * @param {string} binPath
 */
export function createIsolatedClaudeSandbox(prefix, binPath) {
  // Resolve symlinks: on macOS `os.tmpdir()` is `/var/folders/...` -> `/private/var/folders/...`,
  // and Claude Code keys workspace trust and rule paths on the real path.
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  const homeDir = path.join(tmpRoot, 'home');
  const cfgDir = path.join(homeDir, '.claude');
  fs.mkdirSync(cfgDir, { recursive: true });

  const baseEnv = { ...process.env };
  for (const key of Object.keys(baseEnv)) {
    if (
      key.startsWith('ORCA_') ||
      key.startsWith('CLAUDE_CODE_OAUTH') ||
      key === 'ANTHROPIC_AUTH_TOKEN'
    ) {
      delete baseEnv[key];
    }
  }
  baseEnv.HOME = homeDir;
  baseEnv.USERPROFILE = homeDir;
  baseEnv.CLAUDE_CONFIG_DIR = cfgDir;
  baseEnv.ANTHROPIC_API_KEY = 'sk-ant-mock-sp3-local';
  baseEnv.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1';

  // Interactive (`--bg`) sessions use `ANTHROPIC_API_KEY` only when its last 20 characters are in
  // `customApiKeyResponses.approved` (the "Use custom API key" answer); `-p` runs use it regardless.
  fs.writeFileSync(
    path.join(cfgDir, '.claude.json'),
    JSON.stringify(
      {
        customApiKeyResponses: {
          approved: [baseEnv.ANTHROPIC_API_KEY.trim().slice(-20)],
          rejected: [],
        },
      },
      null,
      2,
    ),
    'utf8',
  );

  /**
   * Pre-seeds workspace trust in the isolated `.claude.json` for `trustedDirs`.
   * @param {string[]} trustedDirs
   */
  function trustDirectories(trustedDirs) {
    const claudeJsonPath = path.join(cfgDir, '.claude.json');
    const current = fs.existsSync(claudeJsonPath)
      ? JSON.parse(fs.readFileSync(claudeJsonPath, 'utf8'))
      : {};
    current.projects = current.projects || {};
    for (const dir of trustedDirs) {
      current.projects[dir] = { hasTrustDialogAccepted: true, allowedTools: [] };
      current.projects[dir.replace(/\\/g, '/')] = { hasTrustDialogAccepted: true, allowedTools: [] };
    }
    fs.writeFileSync(claudeJsonPath, JSON.stringify(current, null, 2), 'utf8');
  }

  function execSyncClaude(args, opts = {}) {
    const res = cp.spawnSync(binPath, args, {
      cwd: opts.cwd || homeDir,
      env: { ...baseEnv, ...(opts.env || {}) },
      stdio: opts.input !== undefined ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
      input: opts.input,
      encoding: 'utf8',
      timeout: opts.timeout || 25000,
      windowsHide: true,
    });
    return {
      exitCode: res.status,
      stdout: res.stdout || '',
      stderr: res.stderr || '',
    };
  }

  function execAsyncClaude(args, opts = {}) {
    return new Promise((resolve) => {
      const child = cp.spawn(binPath, args, {
        cwd: opts.cwd || homeDir,
        env: { ...baseEnv, ...(opts.env || {}) },
        stdio: opts.input !== undefined ? ['pipe', 'pipe', 'pipe'] : ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      if (opts.input !== undefined && child.stdin) {
        child.stdin.write(opts.input);
        child.stdin.end();
      }
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => {
        stdout += d.toString('utf8');
      });
      child.stderr.on('data', (d) => {
        stderr += d.toString('utf8');
      });
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }, opts.timeout || 30000);
      child.on('close', (exitCode) => {
        clearTimeout(timer);
        resolve({ exitCode, stdout, stderr });
      });
    });
  }

  /**
   * Lists processes started for this sandbox: their command line names the sandbox's temp root
   * (the daemon's `--spawned-by` cwd) or its daemon folder (`/tmp/cc-daemon-<uid>/<hash>/`, the
   * spare `bg-pty-host`/`bg-spare` processes). POSIX only; returns [] on Windows.
   * @param {string[]} markers
   * @returns {Array<{ pid: number, command: string }>}
   */
  function listSandboxProcesses(markers) {
    if (process.platform === 'win32' || markers.length === 0) return [];
    let out = '';
    try {
      out = cp.execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    } catch {
      return [];
    }
    const found = [];
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!m || Number(m[1]) === process.pid) continue;
      if (markers.some((marker) => m[2].includes(marker))) {
        found.push({ pid: Number(m[1]), command: m[2] });
      }
    }
    return found;
  }

  /** @type {Array<{ pid: number, command: string }>} */
  let lingeringAfterCleanup = [];

  async function cleanup() {
    const pidsToTerminate = new Set();
    const markers = [tmpRoot];
    try {
      const daemonLog = path.join(cfgDir, 'daemon.log');
      if (fs.existsSync(daemonLog)) {
        const m = /control socket bound at (\S+)[\\/]control\.sock/.exec(
          fs.readFileSync(daemonLog, 'utf8'),
        );
        if (m) markers.push(m[1]);
      }
    } catch {
      // ignore
    }
    try {
      const sessionsDir = path.join(cfgDir, 'sessions');
      if (fs.existsSync(sessionsDir)) {
        for (const f of fs.readdirSync(sessionsDir)) {
          if (!f.endsWith('.json')) continue;
          const rec = JSON.parse(fs.readFileSync(path.join(sessionsDir, f), 'utf8'));
          if (rec.jobId) {
            try {
              execSyncClaude(['stop', rec.jobId]);
            } catch {
              // ignore
            }
          }
          if (rec.pid) pidsToTerminate.add(rec.pid);
        }
      }
      const rosterPath = path.join(cfgDir, 'daemon', 'roster.json');
      if (fs.existsSync(rosterPath)) {
        const roster = JSON.parse(fs.readFileSync(rosterPath, 'utf8'));
        for (const [id, worker] of Object.entries(roster.workers || {})) {
          try {
            execSyncClaude(['stop', id]);
          } catch {
            // ignore
          }
          if (worker && typeof worker === 'object' && 'pid' in worker && worker.pid) {
            pidsToTerminate.add(Number(worker.pid));
          }
        }
        if (roster.supervisorPid) {
          pidsToTerminate.add(Number(roster.supervisorPid));
        }
      }
    } catch {
      // ignore cleanup read errors
    }

    for (const pid of pidsToTerminate) {
      try {
        process.kill(pid);
      } catch {
        // already exited
      }
    }

    await new Promise((r) => setTimeout(r, 500));
    // Orphaned spare hosts exit on their own within a few seconds; terminate any that do not.
    let lingering = listSandboxProcesses(markers);
    for (let i = 0; i < 30 && lingering.length > 0; i++) {
      if (i === 20) {
        for (const p of lingering) {
          try {
            process.kill(p.pid);
          } catch {
            // already exited
          }
        }
      }
      await new Promise((r) => setTimeout(r, 500));
      lingering = listSandboxProcesses(markers);
    }
    lingeringAfterCleanup = lingering;
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    return !fs.existsSync(tmpRoot) && lingering.length === 0;
  }

  return {
    tmpRoot,
    homeDir,
    cfgDir,
    baseEnv,
    trustDirectories,
    execSyncClaude,
    execAsyncClaude,
    cleanup,
    lingeringAfterCleanup: () => lingeringAfterCleanup,
  };
}

/**
 * Starts a local `127.0.0.1` mock Anthropic Messages API server for deterministic offline testing.
 * @param {(parsedBody: any, mainTurnIndex: number) => Promise<Array<any> | null> | Array<any> | null} [onMainTurn]
 */
export async function startMockAnthropicServer(onMainTurn) {
  const mainTurns = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', async () => {
      if (!req.url?.startsWith('/v1/messages')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }

      const parsed = JSON.parse(body);
      const isMain = Array.isArray(parsed.tools) && parsed.tools.length > 0;
      if (!isMain) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            id: 'msg_side',
            type: 'message',
            role: 'assistant',
            model: parsed.model || 'claude-sonnet-4-6',
            content: [{ type: 'text', text: 'ok' }],
            stop_reason: 'end_turn',
            usage: { input_tokens: 1, output_tokens: 1 },
          }),
        );
        return;
      }

      mainTurns.push(parsed);
      const idx = mainTurns.length;
      const requestedToolUses = onMainTurn ? await onMainTurn(parsed, idx) : null;

      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });

      const events = [
        {
          type: 'message_start',
          message: {
            id: `msg_main_${idx}`,
            type: 'message',
            role: 'assistant',
            model: parsed.model || 'claude-sonnet-4-6',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 10 },
          },
        },
      ];

      if (Array.isArray(requestedToolUses) && requestedToolUses.length > 0) {
        requestedToolUses.forEach((tu, blockIdx) => {
          events.push({
            type: 'content_block_start',
            index: blockIdx,
            content_block: { type: 'tool_use', id: tu.id, name: tu.name, input: {} },
          });
          events.push({
            type: 'content_block_delta',
            index: blockIdx,
            delta: { type: 'input_json_delta', partial_json: JSON.stringify(tu.input) },
          });
          events.push({ type: 'content_block_stop', index: blockIdx });
        });
        events.push({
          type: 'message_delta',
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 20 },
        });
      } else {
        events.push({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        });
        events.push({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: `Mock turn ${idx} complete.` },
        });
        events.push({ type: 'content_block_stop', index: 0 });
        events.push({
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 6 },
        });
      }
      events.push({ type: 'message_stop' });

      for (const ev of events) {
        res.write(`event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      }
      res.end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    mainTurns,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
