import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canonicalizeMessagingSocketPath,
  derivePeerKeyFilename,
  findSessionRecordByRefId,
  mapAgentEntryLiveness,
  parseBgSpawnOutput,
  toClaudeRulePath,
} from './claude-harness.mjs';
import { runBgAndSessionsProbe } from './probe-bg-and-sessions.mjs';
import { runPermissionsAndSkillsProbe } from './probe-permissions-and-skills.mjs';

test('spike:SP-3-unit-helpers', () => {
  const parsed = parseBgSpawnOutput(
    'backgrounded · ef74c906 · job-1-r2\n  claude agents             list sessions\n  claude stop ef74c906      stop this session\n',
  );
  assert.deepEqual(parsed, { id: 'ef74c906', name: 'job-1-r2' });
  assert.equal(parseBgSpawnOutput('unexpected output'), null);

  // Live-verified Windows SHA-256 peer key filename vector from Claude Code 2.1.312:
  const winPipe = '\\\\.\\pipe\\LOCAL\\cc-msg-09014bd0c0285db8ad026e1d3ec5d471';
  assert.equal(
    canonicalizeMessagingSocketPath(winPipe, 'win32'),
    '\\\\.\\pipe\\local\\cc-msg-09014bd0c0285db8ad026e1d3ec5d471',
  );
  assert.equal(
    derivePeerKeyFilename(24628, winPipe, 'win32'),
    '24628.12c8172890fd62aeb85b8a357ab660997a7e51deb8542a8f249fbf52962f963e.key',
  );

  // POSIX socket canonicalization
  assert.equal(
    canonicalizeMessagingSocketPath('/tmp/cc-socks-501/12345.sock', 'darwin'),
    '/tmp/cc-socks-501/12345.sock',
  );
  // Live-verified macOS vector from Claude Code 2.1.332 (socket `/tmp/cc-socks/<pid>.sock`):
  assert.equal(
    derivePeerKeyFilename(49209, '/tmp/cc-socks/49209.sock', 'darwin'),
    '49209.696642f736a13eef07607f0fa15a9179d1f796e949d9aa4b90f10d967bc1cd19.key',
  );

  // Cross-platform root-anchored `//` path formatting for Read(...) and Edit(...)
  assert.equal(
    toClaudeRulePath('/Users/alice/plexus-data', '.plexus/agent.token', 'darwin'),
    '//Users/alice/plexus-data/.plexus/agent.token',
  );
  assert.equal(
    toClaudeRulePath('/home/alice/plexus-config/', '**', 'linux'),
    '//home/alice/plexus-config/**',
  );
  assert.equal(
    toClaudeRulePath('C:\\Users\\stuar\\plexus-data', '.plexus/agent.token', 'win32'),
    '//c/Users/stuar/plexus-data/.plexus/agent.token',
  );

  // Session matching for both `--bg` short jobId and foreground UUID sessionId
  const records = [
    { pid: 1001, sessionId: 'ef74c906-f72e-425f-bb1d-fc484a772583', jobId: 'ef74c906', kind: 'bg' },
    { pid: 1002, sessionId: '99887766-1111-2222-3333-444455556666', kind: 'interactive' },
  ];
  assert.equal(findSessionRecordByRefId(records, 'ef74c906')?.pid, 1001);
  assert.equal(findSessionRecordByRefId(records, 'ef74c906-f72e-425f-bb1d-fc484a772583')?.pid, 1001);
  assert.equal(findSessionRecordByRefId(records, '99887766-1111-2222-3333-444455556666')?.pid, 1002);
  assert.equal(findSessionRecordByRefId(records, 'deadbeef'), null);

  // Liveness mapping from `claude agents [--all] --json`
  assert.equal(mapAgentEntryLiveness({ status: 'busy', state: 'working' }), 'running');
  assert.equal(mapAgentEntryLiveness({ status: 'idle', state: 'working' }), 'idle');
  assert.equal(mapAgentEntryLiveness({ state: 'stopped' }), 'exited');
  assert.equal(mapAgentEntryLiveness({ state: 'done' }), 'exited');
});

test('spike:SP-3-bg-and-sessions', async () => {
  const res = await runBgAndSessionsProbe();
  if (res.skipped) {
    assert.equal(typeof res.reason, 'string');
    return;
  }
  assert.equal(res.bgWithPrintConflict.exitCode, 1);
  assert.match(res.bgWithPrintConflict.stderr, /--bg and --print conflict/);
  assert.equal(res.bgStdin20k.exitCode, 0);
  assert.equal(res.bgStdin20k.deliveredFull20k, true);
  assert.equal(res.worktreeSpawn.exitCode, 0);
  assert.match(res.worktreeSpawn.jobId, /^[0-9a-f]{6,12}$/);
  assert.equal(res.agentsJsonStates.whileRunningStatus, 'busy');
  assert.equal(res.agentsJsonStates.whileIdleStatus, 'idle');
  assert.equal(res.socketWakeIdle.wokeAndRanNextTurn, true);
  assert.equal(res.socketWakeIdle.keyFilenameDerivedFromSocketPath, true);
  if (res.platform === 'win32') {
    assert.match(res.socketWakeIdle.observedSocketPattern, /^\\\\\.\\pipe\\LOCAL\\cc-msg-<32hex>$/);
  } else {
    assert.match(res.socketWakeIdle.observedSocketPattern, /\/cc-socks[^/]*\/<pid>\.sock$/);
  }
  assert.equal(res.socketQueueWhileBusyManual.queuedAndRanNextTurn, true);
  assert.equal(res.stopBehavior.fullUuidStopExitCode, 1);
  assert.equal(res.stopBehavior.shortIdStopExitCode, 0);
  assert.equal(res.stopBehavior.repeatStopExitCode, 0);
  assert.equal(res.stopBehavior.unknownIdStopExitCode, 1);
  assert.equal(res.stopBehavior.activeAgentsAfterStopCount, 0);
  assert.equal(res.stopBehavior.allAgentsAfterStopState, 'stopped');
  assert.equal(res.stopBehavior.worktreeLeftIntact, true);
  assert.equal(res.stopBehavior.gitWorktreeRemoveWithoutForceOk, true);
  assert.equal(res.cleanupVerified, true);
});

test('spike:SP-3-permissions-and-skills', async () => {
  const res = await runPermissionsAndSkillsProbe();
  if (res.skipped) {
    assert.equal(typeof res.reason, 'string');
    return;
  }
  assert.equal(res.writeRuleAloneBug.emittedWarningOnStderr, true);
  assert.equal(res.writeRuleAloneBug.fileWasWrittenDespiteDenyWriteRule, true);
  assert.equal(res.pathRulesEnforced.readDeniedTokenBlocked, true);
  assert.equal(res.pathRulesEnforced.readAllowedJobSucceeded, true);
  assert.equal(res.pathRulesEnforced.editDeniedJobBlocked, true);
  assert.equal(res.pathRulesEnforced.writeDeniedConfigBlockedByEditRule, true);
  assert.equal(res.pathRulesEnforced.writeAllowedNotesSucceededByEditRule, true);
  assert.equal(res.bashPrefixRules.echoAllowedOk, true);
  assert.equal(res.bashPrefixRules.gitPushBareDenied, true);
  assert.equal(res.bashPrefixRules.gitPushArgsDenied, true);
  assert.equal(res.bashPrefixRules.plexusInitBareDeniedOverAllow, true);
  assert.equal(res.bashPrefixRules.plexusInitArgsDeniedOverAllow, true);
  assert.equal(res.bashPrefixRules.cmdkeyDenied, true);
  assert.equal(res.bashPrefixRules.editGlobstarDeniedWriteInCwd, true);
  assert.equal(res.marketplaceSkills.installedWithoutPrompt, true);
  assert.deepEqual(res.marketplaceSkills.initialSkills, ['plexus:review-pr', 'plexus:triage']);
  assert.equal(res.marketplaceSkills.pluginMcpCallAllowedAndInheritedToken, true);
  assert.deepEqual(res.marketplaceSkills.updatedSkillsAfterRemoval, [
    'plexus:dispatch',
    'plexus:triage',
  ]);
  assert.equal(res.marketplaceSkills.uninstalledCleanly, true);
  assert.equal(res.marketplaceSkills.uninstall.exitCode, 0);
  assert.equal(res.marketplaceSkills.marketplaceRemove.exitCode, 0);
  assert.equal(
    res.marketplaceSkills.pluginIdsAfterUninstall.some((id) => id.startsWith('plexus@')),
    false,
  );
  assert.equal(res.marketplaceSkills.repeatUninstallExitCodeWhenAbsent, 1);
  assert.equal(res.cleanupVerified, true);
});
