import cp from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createIsolatedClaudeSandbox,
  derivePeerKeyFilename,
  findSessionRecordByRefId,
  parseBgSpawnOutput,
  resolveClaudeBinary,
  sendWakeToSessionSocket,
  startMockAnthropicServer,
} from './claude-harness.mjs';

function readSessionRecords(cfgDir) {
  const sessionsDir = path.join(cfgDir, 'sessions');
  if (!fs.existsSync(sessionsDir)) return [];
  const out = [];
  for (const name of fs.readdirSync(sessionsDir)) {
    if (!name.endsWith('.json')) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(path.join(sessionsDir, name), 'utf8')));
    } catch {
      // ignore transient partial write
    }
  }
  return out;
}

function readPeerToken(cfgDir, rec) {
  const sessionsDir = path.join(cfgDir, 'sessions');
  const exactKeyName = derivePeerKeyFilename(rec.pid, rec.messagingSocketPath);
  const exactKeyPath = path.join(sessionsDir, exactKeyName);
  if (fs.existsSync(exactKeyPath)) {
    const data = JSON.parse(fs.readFileSync(exactKeyPath, 'utf8'));
    return { keyFilename: exactKeyName, peerToken: data.peerToken, derivedExactly: true };
  }
  const fallback = fs
    .readdirSync(sessionsDir)
    .find((f) => f.startsWith(`${rec.pid}.`) && f.endsWith('.key'));
  if (!fallback) return { keyFilename: null, peerToken: undefined, derivedExactly: false };
  const data = JSON.parse(fs.readFileSync(path.join(sessionsDir, fallback), 'utf8'));
  return { keyFilename: fallback, peerToken: data.peerToken, derivedExactly: false };
}

export async function runBgAndSessionsProbe() {
  const cli = resolveClaudeBinary();
  if (!cli.available || !cli.binPath) {
    return { skipped: true, reason: cli.reason || 'Claude CLI unavailable' };
  }

  let holdNextTurn = false;
  let releaseHeldTurn = null;
  const api = await startMockAnthropicServer(async () => {
    if (holdNextTurn) {
      holdNextTurn = false;
      await new Promise((resolve) => {
        releaseHeldTurn = resolve;
      });
    }
    return null;
  });

  const sb = createIsolatedClaudeSandbox('px-sp3-bg-', cli.binPath);
  const apiEnv = { ANTHROPIC_BASE_URL: api.baseUrl };

  try {
    const repoDir = path.join(sb.tmpRoot, 'repo');
    const wtRoot = path.join(sb.tmpRoot, 'worktrees');
    fs.mkdirSync(repoDir, { recursive: true });
    fs.mkdirSync(wtRoot, { recursive: true });

    const gitOpts = { cwd: repoDir, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true };
    cp.execFileSync('git', ['init', '-b', 'main'], gitOpts);
    cp.execFileSync('git', ['config', 'user.email', 'sp3@plexus.local'], gitOpts);
    cp.execFileSync('git', ['config', 'user.name', 'Plexus SP-3'], gitOpts);
    fs.writeFileSync(path.join(repoDir, 'README.md'), '# SP-3 Repo\n', 'utf8');
    cp.execFileSync('git', ['add', 'README.md'], gitOpts);
    cp.execFileSync('git', ['commit', '-m', 'init'], gitOpts);

    // Trust only the parent repo; verify external git worktrees inherit trust automatically.
    sb.trustDirectories([repoDir]);

    // 1. Verify `--bg` + `-p` conflict vs spec `runtime.md` §6
    const conflictRes = sb.execSyncClaude(
      ['--bg', '--name', 'conflict-worker', '--model', 'sonnet', '-p', 'Hello'],
      { cwd: repoDir, env: apiEnv },
    );
    const bgWithPrintConflict = {
      exitCode: conflictRes.exitCode,
      stderr: conflictRes.stderr.trim(),
    };

    // 2. Verify 20,000-character prompt via stdin on `claude --bg` (no `-p`, no positional prompt)
    const prompt20k = `START_${'X'.repeat(19988)}_END`;
    const stdinSpawn = sb.execSyncClaude(['--bg', '--name', 'stdin20k-worker', '--model', 'sonnet'], {
      cwd: repoDir,
      env: apiEnv,
      input: prompt20k,
    });
    const stdinParsed = parseBgSpawnOutput(stdinSpawn.stdout);
    for (let i = 0; i < 40 && api.mainTurns.length < 1; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const deliveredFull20k = JSON.stringify(api.mainTurns[0]?.messages || []).includes(prompt20k);
    if (stdinParsed?.id) {
      sb.execSyncClaude(['stop', stdinParsed.id], { cwd: repoDir, env: apiEnv });
    }
    const bgStdin20k = {
      exitCode: stdinSpawn.exitCode,
      jobId: stdinParsed?.id || null,
      deliveredFull20k,
    };

    // 3. External git worktree creation (`host.md` §7) + `--bg --name` spawn while holding Turn 1 (`busy`)
    const wtPath = path.join(wtRoot, 'job1-r1');
    cp.execFileSync(
      'git',
      ['-C', repoDir, 'worktree', 'add', '-b', 'item/job1-r1', wtPath, 'main'],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
    );

    holdNextTurn = true;
    releaseHeldTurn = null;
    const wtSpawn = sb.execSyncClaude(
      ['--bg', '--name', 'job1-r1', '--model', 'sonnet', '--', '- Run worker task in worktree'],
      { cwd: wtPath, env: apiEnv },
    );
    const wtParsed = parseBgSpawnOutput(wtSpawn.stdout);
    const jobId = wtParsed?.id || '';

    for (let i = 0; i < 40 && !releaseHeldTurn; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }

    // Inspect `claude agents --json` while RUNNING (`busy`)
    const runningAgentsOut = sb.execSyncClaude(['agents', '--json'], { cwd: repoDir, env: apiEnv });
    const runningAgents = JSON.parse(runningAgentsOut.stdout || '[]');
    const runningEntry = runningAgents.find((a) => a.id === jobId);

    // Release Turn 1 and wait for `idle`
    if (releaseHeldTurn) {
      const fn = releaseHeldTurn;
      releaseHeldTurn = null;
      fn();
    }

    let idleEntry = null;
    let idleSessionRec = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 200));
      const idleOut = sb.execSyncClaude(['agents', '--json'], { cwd: repoDir, env: apiEnv });
      const arr = JSON.parse(idleOut.stdout || '[]');
      const found = arr.find((a) => a.id === jobId && a.status === 'idle');
      const rec = findSessionRecordByRefId(readSessionRecords(sb.cfgDir), jobId);
      if (found && rec && rec.status === 'idle' && rec.messagingSocketPath) {
        idleEntry = found;
        idleSessionRec = rec;
        break;
      }
    }

    if (!idleSessionRec) {
      throw new Error(
        `No idle session record for job ${JSON.stringify(jobId)}: spawn exit ${wtSpawn.exitCode}, ` +
          `stdout ${JSON.stringify(wtSpawn.stdout.trim())}, stderr ${JSON.stringify(wtSpawn.stderr.trim())}`,
      );
    }

    // 4. Wake idle session over `messagingSocketPath` (`sessions/<pid>.json` + `<pid>.<sha256>.key`)
    const turnsBeforeIdleWake = api.mainTurns.length;
    const { keyFilename, peerToken, derivedExactly } = readPeerToken(sb.cfgDir, idleSessionRec);
    await sendWakeToSessionSocket(
      idleSessionRec.messagingSocketPath,
      peerToken,
      'Plexus wake: check mailbox item 1',
    );
    for (let i = 0; i < 40 && api.mainTurns.length <= turnsBeforeIdleWake; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const wokeAndRanNextTurn =
      api.mainTurns.length > turnsBeforeIdleWake &&
      JSON.stringify(api.mainTurns[api.mainTurns.length - 1].messages).includes(
        'Plexus wake: check mailbox item 1',
      );

    // Wait for idle again, then test `claude stop` behavior & worktree preservation!
    for (let i = 0; i < 30; i++) {
      const rec = findSessionRecordByRefId(readSessionRecords(sb.cfgDir), jobId);
      if (!rec || rec.status === 'idle') break;
      await new Promise((r) => setTimeout(r, 150));
    }

    // Full UUID fails `claude stop`, short `jobId` succeeds, repeat `claude stop` is idempotent (0), unknown id fails (1)
    const fullUuidStop = sb.execSyncClaude(['stop', idleSessionRec.sessionId], {
      cwd: repoDir,
      env: apiEnv,
    });
    const shortIdStop = sb.execSyncClaude(['stop', jobId], { cwd: repoDir, env: apiEnv });
    const repeatStop = sb.execSyncClaude(['stop', jobId], { cwd: repoDir, env: apiEnv });
    const unknownStop = sb.execSyncClaude(['stop', 'deadbeef'], { cwd: repoDir, env: apiEnv });

    await new Promise((r) => setTimeout(r, 500));
    const activeAfterStop = JSON.parse(
      sb.execSyncClaude(['agents', '--json'], { cwd: repoDir, env: apiEnv }).stdout || '[]',
    );
    const allAfterStop = JSON.parse(
      sb.execSyncClaude(['agents', '--all', '--json'], { cwd: repoDir, env: apiEnv }).stdout || '[]',
    );
    const stoppedWtEntry = allAfterStop.find((a) => a.id === jobId);

    const worktreeLeftIntact = fs.existsSync(wtPath) && fs.existsSync(path.join(wtPath, 'README.md'));
    // Wait until worker process releases cwd handle so `git worktree remove` without `--force` succeeds
    let gitWorktreeRemoveWithoutForceOk = false;
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        cp.execFileSync('git', ['-C', repoDir, 'worktree', 'remove', wtPath], {
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        });
        gitWorktreeRemoveWithoutForceOk = !fs.existsSync(wtPath);
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }

    // 5. Queue message while BUSY in `--permission-mode manual`
    holdNextTurn = true;
    releaseHeldTurn = null;
    const busySpawn = sb.execSyncClaude(
      [
        '--bg',
        '--name',
        'manual-busy-worker',
        '--permission-mode',
        'manual',
        '--model',
        'sonnet',
        'Long running turn 1',
      ],
      { cwd: repoDir, env: apiEnv },
    );
    const busyJobId = parseBgSpawnOutput(busySpawn.stdout)?.id || '';
    for (let i = 0; i < 40 && !releaseHeldTurn; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    let busyRec = null;
    for (let i = 0; i < 25; i++) {
      busyRec = findSessionRecordByRefId(readSessionRecords(sb.cfgDir), busyJobId);
      if (busyRec?.messagingSocketPath) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    if (!busyRec) {
      throw new Error(
        `No session record for busy job ${JSON.stringify(busyJobId)}: spawn exit ${busySpawn.exitCode}, ` +
          `stderr ${JSON.stringify(busySpawn.stderr.trim())}`,
      );
    }
    const turnsBeforeBusyQueue = api.mainTurns.length;
    const busyAuth = readPeerToken(sb.cfgDir, busyRec);
    await sendWakeToSessionSocket(
      busyRec.messagingSocketPath,
      busyAuth.peerToken,
      'Queued wake while busy in manual mode',
    );
    if (releaseHeldTurn) {
      const fn = releaseHeldTurn;
      releaseHeldTurn = null;
      fn();
    }
    for (let i = 0; i < 40 && api.mainTurns.length <= turnsBeforeBusyQueue; i++) {
      await new Promise((r) => setTimeout(r, 200));
    }
    const queuedAndRanNextTurn =
      api.mainTurns.length > turnsBeforeBusyQueue &&
      JSON.stringify(api.mainTurns[api.mainTurns.length - 1].messages).includes(
        'Queued wake while busy in manual mode',
      );
    sb.execSyncClaude(['stop', busyJobId], { cwd: repoDir, env: apiEnv });

    const cleanupVerified = await sb.cleanup();
    await api.close();

    return {
      skipped: false,
      platform: process.platform,
      nodeVersion: process.version,
      cliVersion: cli.version,
      binPath: cli.binPath,
      bgWithPrintConflict,
      bgStdin20k,
      worktreeSpawn: {
        exitCode: wtSpawn.exitCode,
        jobId,
        rawStdout: wtSpawn.stdout.trim(),
        rawStderr: wtSpawn.stderr.trim(),
      },
      agentsJsonStates: {
        whileRunningStatus: runningEntry?.status || null,
        whileIdleStatus: idleEntry?.status || null,
        runningSample: runningEntry || null,
        idleSample: idleEntry || null,
      },
      socketWakeIdle: {
        wokeAndRanNextTurn,
        socketKind: process.platform === 'win32' ? 'named-pipe' : 'unix-domain-socket',
        observedSocketPath: idleSessionRec.messagingSocketPath,
        observedSocketPattern: idleSessionRec.messagingSocketPath
          .split(String(idleSessionRec.pid))
          .join('<pid>')
          .replace(/cc-msg-[0-9a-f]{32}/, 'cc-msg-<32hex>'),
        keyFilename,
        keyFilenameDerivedFromSocketPath: derivedExactly,
      },
      socketQueueWhileBusyManual: {
        queuedAndRanNextTurn,
      },
      stopBehavior: {
        fullUuidStopExitCode: fullUuidStop.exitCode,
        fullUuidStopStderr: fullUuidStop.stderr.trim(),
        shortIdStopExitCode: shortIdStop.exitCode,
        shortIdStopStdout: shortIdStop.stdout.trim(),
        repeatStopExitCode: repeatStop.exitCode,
        unknownIdStopExitCode: unknownStop.exitCode,
        unknownIdStopStderr: unknownStop.stderr.trim(),
        activeAgentsAfterStopCount: activeAfterStop.filter((a) => a.id === jobId).length,
        allAgentsAfterStopState: stoppedWtEntry?.state || null,
        worktreeLeftIntact,
        gitWorktreeRemoveWithoutForceOk,
      },
      cleanupVerified,
      lingeringProcessesAfterCleanup: sb.lingeringAfterCleanup(),
    };
  } catch (err) {
    if (releaseHeldTurn) releaseHeldTurn();
    await sb.cleanup();
    await api.close();
    throw err;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = await runBgAndSessionsProbe();
  console.log(JSON.stringify(result, null, 2));
}
