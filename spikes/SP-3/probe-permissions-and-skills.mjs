import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  createIsolatedClaudeSandbox,
  resolveClaudeBinary,
  startMockAnthropicServer,
  toClaudeRulePath,
} from './claude-harness.mjs';

function extractToolResults(messages) {
  const map = new Map();
  for (const msg of messages || []) {
    if (!Array.isArray(msg.content)) continue;
    for (const block of msg.content) {
      if (block.type === 'tool_result' && block.tool_use_id) {
        map.set(block.tool_use_id, {
          isError: Boolean(block.is_error),
          text:
            typeof block.content === 'string' ? block.content : JSON.stringify(block.content || ''),
        });
      }
    }
  }
  return map;
}

async function runToolUseRoundTrip(sb, { cwd, settings, extraArgs = [], extraEnv = {}, toolUses }) {
  let capturedToolResults = new Map();
  let capturedSystemAndMessages = '';

  const api = await startMockAnthropicServer(async (parsed, idx) => {
    if (idx === 1) {
      capturedSystemAndMessages =
        JSON.stringify(parsed.system || '') + JSON.stringify(parsed.messages || '');
      return toolUses;
    }
    capturedToolResults = extractToolResults(parsed.messages);
    return null;
  });

  try {
    const args = ['-p', 'Run SP-3 tool check', '--model', 'sonnet', '--permission-prompts', 'none'];
    let settingsFile = null;
    if (settings) {
      settingsFile = path.join(
        sb.tmpRoot,
        `settings-${Date.now()}-${Math.random().toString(16).slice(2)}.json`,
      );
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), 'utf8');
      args.push('--settings', settingsFile);
    }
    args.push(...extraArgs);

    const execRes = await sb.execAsyncClaude(args, {
      cwd,
      env: { ANTHROPIC_BASE_URL: api.baseUrl, ...extraEnv },
    });
    return {
      execRes,
      toolResults: capturedToolResults,
      systemAndMessages: capturedSystemAndMessages,
    };
  } finally {
    await api.close();
  }
}

export async function runPermissionsAndSkillsProbe() {
  const cli = resolveClaudeBinary();
  if (!cli.available || !cli.binPath) {
    return { skipped: true, reason: cli.reason || 'Claude CLI unavailable' };
  }

  const sb = createIsolatedClaudeSandbox('px-sp3-perm-', cli.binPath);
  try {
    const workDir = path.join(sb.tmpRoot, 'work');
    const dataDir = path.join(sb.tmpRoot, 'data');
    const configDir = path.join(sb.tmpRoot, 'config');
    const mktDir = path.join(sb.tmpRoot, 'marketplace');

    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(path.join(dataDir, '.plexus'), { recursive: true });
    fs.mkdirSync(path.join(dataDir, 'jobs', 'j1', 'notes'), { recursive: true });
    fs.mkdirSync(configDir, { recursive: true });

    const tokenPath = path.join(dataDir, '.plexus', 'agent.token');
    const jobMdPath = path.join(dataDir, 'jobs', 'j1', 'job.md');
    const cfgYamlPath = path.join(configDir, 'plexus.yaml');
    fs.writeFileSync(tokenPath, 'pxa_SECRET_AGENT_TOKEN\n', 'utf8');
    fs.writeFileSync(jobMdPath, '# Job 1\nOriginal content\n', 'utf8');
    fs.writeFileSync(cfgYamlPath, 'runtime: claude-code\n', 'utf8');

    // 1. Prove `Write(path)` alone in `deny` emits a stderr warning AND fails to block `Write`
    const writeBugTarget = path.join(workDir, 'write-rule-only.txt');
    const writeBugRun = await runToolUseRoundTrip(sb, {
      cwd: workDir,
      extraArgs: ['--permission-mode', 'acceptEdits'],
      settings: {
        permissions: {
          allow: [],
          deny: [`Write(${toClaudeRulePath(workDir, 'write-rule-only.txt')})`],
        },
      },
      toolUses: [
        {
          id: 'tu_write_bug',
          name: 'Write',
          input: { file_path: writeBugTarget, content: 'written despite Write() deny\n' },
        },
      ],
    });
    const writeRuleAloneBug = {
      emittedWarningOnStderr: writeBugRun.execRes.stderr.includes(
        'is not matched by file permission checks — only Edit(path) rules are',
      ),
      warningStderrExcerpt: writeBugRun.execRes.stderr.trim(),
      fileWasWrittenDespiteDenyWriteRule: fs.existsSync(writeBugTarget),
    };

    // 2. Verify `Read(//...)` and `Edit(//...)` (covering both `Edit` and `Write`) at launch (`--settings`)
    const notesAllowedTarget = path.join(dataDir, 'jobs', 'j1', 'notes', 'worker-note.md');
    const configDeniedTarget = path.join(configDir, 'unauthorized.yaml');
    const pathRun = await runToolUseRoundTrip(sb, {
      cwd: workDir,
      settings: {
        permissions: {
          allow: [
            `Read(${toClaudeRulePath(dataDir, '**')})`,
            `Edit(${toClaudeRulePath(dataDir, 'jobs/*/notes/**')})`,
          ],
          deny: [
            `Read(${toClaudeRulePath(dataDir, '.plexus/agent.token')})`,
            `Edit(${toClaudeRulePath(configDir, '**')})`,
            `Edit(${toClaudeRulePath(dataDir, 'jobs/*/job.md')})`,
          ],
          ask: [],
        },
      },
      toolUses: [
        { id: 'read_token', name: 'Read', input: { file_path: tokenPath } },
        { id: 'read_job', name: 'Read', input: { file_path: jobMdPath } },
        {
          id: 'edit_job',
          name: 'Edit',
          input: { file_path: jobMdPath, old_string: 'Original content', new_string: 'Modified' },
        },
        {
          id: 'write_cfg',
          name: 'Write',
          input: { file_path: configDeniedTarget, content: 'hacked: true\n' },
        },
        {
          id: 'write_notes',
          name: 'Write',
          input: { file_path: notesAllowedTarget, content: '# Allowed workspace note\n' },
        },
      ],
    });

    const pathRulesEnforced = {
      zeroStderrWarningsWhenUsingEditOnly: pathRun.execRes.stderr.trim() === '',
      readDeniedTokenBlocked:
        pathRun.toolResults.get('read_token')?.isError === true &&
        pathRun.toolResults
          .get('read_token')
          ?.text.includes('denied by your permission settings'),
      readAllowedJobSucceeded:
        pathRun.toolResults.get('read_job')?.isError === false &&
        pathRun.toolResults.get('read_job')?.text.includes('Original content'),
      editDeniedJobBlocked:
        pathRun.toolResults.get('edit_job')?.isError === true &&
        pathRun.toolResults
          .get('edit_job')
          ?.text.includes('denied by your permission settings'),
      writeDeniedConfigBlockedByEditRule:
        pathRun.toolResults.get('write_cfg')?.isError === true &&
        !fs.existsSync(configDeniedTarget),
      writeAllowedNotesSucceededByEditRule:
        pathRun.toolResults.get('write_notes')?.isError === false &&
        fs.existsSync(notesAllowedTarget),
    };

    // 3. Verify `Bash(<prefix>:*)` allow/deny precedence + `Edit(//**)` write block (`poll`/`reviewer`)
    const cwdBlockedTarget = path.join(workDir, 'blocked-by-globstar.txt');
    const bashRun = await runToolUseRoundTrip(sb, {
      cwd: workDir,
      extraArgs: ['--permission-mode', 'acceptEdits'],
      settings: {
        permissions: {
          allow: ['Bash(echo sp3-ok:*)', 'Bash(plexus:*)'],
          deny: [
            'Edit(//**)',
            'Bash(git push:*)',
            'Bash(plexus open:*)',
            'Bash(plexus init:*)',
            'Bash(cmdkey:*)',
          ],
        },
      },
      toolUses: [
        { id: 'echo_ok', name: 'Bash', input: { command: 'echo sp3-ok 123' } },
        { id: 'git_push_bare', name: 'Bash', input: { command: 'git push' } },
        { id: 'git_push_args', name: 'Bash', input: { command: 'git push origin main' } },
        { id: 'px_init_bare', name: 'Bash', input: { command: 'plexus init' } },
        { id: 'px_init_args', name: 'Bash', input: { command: 'plexus init --yes' } },
        { id: 'cmdkey_list', name: 'Bash', input: { command: 'cmdkey /list' } },
        {
          id: 'write_globstar',
          name: 'Write',
          input: { file_path: cwdBlockedTarget, content: 'should fail\n' },
        },
      ],
    });

    const bashPrefixRules = {
      echoAllowedOk:
        bashRun.toolResults.get('echo_ok')?.isError === false &&
        bashRun.toolResults.get('echo_ok')?.text.includes('sp3-ok 123'),
      gitPushBareDenied: bashRun.toolResults.get('git_push_bare')?.isError === true,
      gitPushArgsDenied: bashRun.toolResults.get('git_push_args')?.isError === true,
      plexusInitBareDeniedOverAllow: bashRun.toolResults.get('px_init_bare')?.isError === true,
      plexusInitArgsDeniedOverAllow: bashRun.toolResults.get('px_init_args')?.isError === true,
      cmdkeyDenied: bashRun.toolResults.get('cmdkey_list')?.isError === true,
      editGlobstarDeniedWriteInCwd:
        bashRun.toolResults.get('write_globstar')?.isError === true &&
        !fs.existsSync(cwdBlockedTarget),
    };

    // 4. Local marketplace plugin (`plexus@plexus-local`): non-interactive skill install, MCP inheritance, update & uninstall
    const miniMcpPath = path.join(sb.tmpRoot, 'mini-plugin-mcp.mjs');
    fs.writeFileSync(
      miniMcpPath,
      [
        "import readline from 'node:readline';",
        'const rl = readline.createInterface({ input: process.stdin, terminal: false });',
        "rl.on('line', (line) => {",
        '  if (!line.trim()) return;',
        '  const msg = JSON.parse(line);',
        '  if (msg.id === undefined) return;',
        "  if (msg.method === 'initialize') {",
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion || "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "plexus", version: "1.0.0" } } }) + "\\n");',
        "  } else if (msg.method === 'tools/list') {",
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "plexus_board_show", description: "Show board. Effect: read.", inputSchema: { type: "object", properties: {} } }] } }) + "\\n");',
        "  } else if (msg.method === 'tools/call') {",
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ ok: true, inheritedToken: process.env.PLEXUS_TOKEN || null }) }] } }) + "\\n");',
        '  } else {',
        '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } }) + "\\n");',
        '  }',
        '});',
      ].join('\n'),
      'utf8',
    );

    const writeLocalMarketplace = (versionHex, skills) => {
      fs.rmSync(mktDir, { recursive: true, force: true });
      fs.mkdirSync(path.join(mktDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(mktDir, 'plexus', '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(mktDir, 'plexus', 'skills'), { recursive: true });

      fs.writeFileSync(
        path.join(mktDir, '.claude-plugin', 'marketplace.json'),
        JSON.stringify(
          {
            name: 'plexus-local',
            owner: { name: 'Plexus' },
            plugins: [{ name: 'plexus', source: './plexus' }],
          },
          null,
          2,
        ),
        'utf8',
      );
      fs.writeFileSync(
        path.join(mktDir, 'plexus', '.claude-plugin', 'plugin.json'),
        JSON.stringify({ name: 'plexus', version: versionHex }, null, 2),
        'utf8',
      );
      fs.writeFileSync(
        path.join(mktDir, 'plexus', '.mcp.json'),
        JSON.stringify(
          {
            mcpServers: {
              plexus: { command: process.execPath, args: [miniMcpPath] },
            },
          },
          null,
          2,
        ),
        'utf8',
      );
      for (const sk of skills) {
        const skDir = path.join(mktDir, 'plexus', 'skills', sk.name);
        fs.mkdirSync(skDir, { recursive: true });
        fs.writeFileSync(
          path.join(skDir, 'SKILL.md'),
          `---\nname: ${sk.name}\ndescription: ${sk.description}\n---\n\n# ${sk.name}\n`,
          'utf8',
        );
      }
    };

    writeLocalMarketplace('a1b2c3d4e5f6', [
      { name: 'triage', description: 'Triage inbox items' },
      { name: 'review-pr', description: 'Review pull requests' },
    ]);

    const addMktRes = sb.execSyncClaude(['plugin', 'marketplace', 'add', mktDir]);
    const installPluginRes = sb.execSyncClaude(['plugin', 'install', 'plexus@plexus-local']);

    // Also test folder-form `.claude/settings.local.json` allowing `mcp__plugin_plexus_plexus`
    const mktWorkDir = path.join(sb.tmpRoot, 'mkt-work');
    fs.mkdirSync(path.join(mktWorkDir, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(mktWorkDir, '.claude', 'settings.local.json'),
      JSON.stringify({ permissions: { allow: ['mcp__plugin_plexus_plexus'], deny: [] } }, null, 2),
      'utf8',
    );

    const mktRun1 = await runToolUseRoundTrip(sb, {
      cwd: mktWorkDir,
      settings: null,
      extraEnv: { PLEXUS_TOKEN: 'pxa_sp3_session_token_check' },
      toolUses: [
        {
          id: 'call_plugin_mcp',
          name: 'mcp__plugin_plexus_plexus__plexus_board_show',
          input: {},
        },
      ],
    });
    const initialSkills = [
      ...new Set(mktRun1.systemAndMessages.match(/plexus:[a-z0-9-]+/g) || []),
    ].sort();
    const mcpResObj = mktRun1.toolResults.get('call_plugin_mcp');
    const pluginMcpCallAllowedAndInheritedToken =
      mcpResObj?.isError === false &&
      mcpResObj.text.includes('pxa_sp3_session_token_check');

    // Update skill list (remove `review-pr`, add `dispatch`) and run marketplace update + plugin update
    writeLocalMarketplace('001122334455', [
      { name: 'triage', description: 'Triage inbox items' },
      { name: 'dispatch', description: 'Dispatch workers' },
    ]);
    const updateMktRes = sb.execSyncClaude(['plugin', 'marketplace', 'update', 'plexus-local']);
    const updatePluginRes = sb.execSyncClaude(['plugin', 'update', 'plexus@plexus-local']);

    const mktRun2 = await runToolUseRoundTrip(sb, {
      cwd: mktWorkDir,
      settings: null,
      toolUses: [],
    });
    const updatedSkillsAfterRemoval = [
      ...new Set(mktRun2.systemAndMessages.match(/plexus:[a-z0-9-]+/g) || []),
    ].sort();

    // Empty skill list uninstall
    const uninstallRes = sb.execSyncClaude(['plugin', 'uninstall', 'plexus@plexus-local']);
    const removeMktRes = sb.execSyncClaude(['plugin', 'marketplace', 'remove', 'plexus-local']);
    const listAfterUninstall = JSON.parse(
      sb.execSyncClaude(['plugin', 'list', '--json']).stdout || '[]',
    );
    // Repeat uninstall when already absent returns exitCode 1 (RC-2 must handle idempotently)
    const repeatUninstallWhenAbsent = sb.execSyncClaude([
      'plugin',
      'uninstall',
      'plexus@plexus-local',
    ]);

    const cleanupVerified = await sb.cleanup();

    return {
      skipped: false,
      platform: process.platform,
      nodeVersion: process.version,
      cliVersion: cli.version,
      writeRuleAloneBug,
      pathRulesEnforced,
      bashPrefixRules,
      marketplaceSkills: {
        installedWithoutPrompt: addMktRes.exitCode === 0 && installPluginRes.exitCode === 0,
        addMarketplaceStdout: addMktRes.stdout.trim(),
        installPluginStdout: installPluginRes.stdout.trim(),
        initialSkills,
        pluginMcpCallAllowedAndInheritedToken,
        updateMarketplaceExitCode: updateMktRes.exitCode,
        updatePluginExitCode: updatePluginRes.exitCode,
        updatedSkillsAfterRemoval,
        uninstalledCleanly:
          uninstallRes.exitCode === 0 &&
          removeMktRes.exitCode === 0 &&
          !listAfterUninstall.some((entry) => String(entry.id).startsWith('plexus@')),
        uninstall: {
          exitCode: uninstallRes.exitCode,
          stdout: uninstallRes.stdout.trim(),
          stderr: uninstallRes.stderr.trim(),
        },
        marketplaceRemove: {
          exitCode: removeMktRes.exitCode,
          stdout: removeMktRes.stdout.trim(),
          stderr: removeMktRes.stderr.trim(),
        },
        // Claude Code 2.1.332 also lists built-in plugins (`<name>@builtin`) in `plugin list --json`.
        pluginIdsAfterUninstall: listAfterUninstall.map((entry) => entry.id),
        repeatUninstallExitCodeWhenAbsent: repeatUninstallWhenAbsent.exitCode,
        repeatUninstallStderrWhenAbsent: repeatUninstallWhenAbsent.stderr.trim(),
      },
      cleanupVerified,
      lingeringProcessesAfterCleanup: sb.lingeringAfterCleanup(),
    };
  } catch (err) {
    await sb.cleanup();
    throw err;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = await runPermissionsAndSkillsProbe();
  console.log(JSON.stringify(result, null, 2));
}
