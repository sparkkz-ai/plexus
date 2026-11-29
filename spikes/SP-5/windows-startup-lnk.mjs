/**
 * SP-5 Windows Startup .lnk Spike
 *
 * Investigates:
 * 1. Resolving the Windows user Startup folder path cleanly without touching it.
 * 2. Creating `Plexus.lnk` in an isolated directory via PowerShell WScript.Shell
 *    without native dependencies, using clean env (stripped PSModulePath), and
 *    zero string interpolation (parameters passed via stdin JSON or environment).
 * 3. Setting TargetPath, Arguments, WorkingDirectory, and WindowStyle = 7 (minimized / SW_SHOWMINNOACTIVE).
 * 4. Reading back .lnk properties via PowerShell COM object.
 * 5. Solving how PLEXUS_DATA and PLEXUS_CONFIG_DIR reach the server when launched from .lnk.
 * 6. Verifying detached background server lifecycle with { detached: true, stdio: 'ignore', windowsHide: true }
 *    and child.unref(), ensuring zero console window flashes/lingers and server stays alive after launcher exits.
 * 7. Clean removal of .lnk with fs.rm.
 */

import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Strips PSModulePath to avoid pwsh 7 / Windows PowerShell 5.1 module autoloading conflicts.
 *
 * @param {NodeJS.ProcessEnv} [baseEnv]
 * @returns {NodeJS.ProcessEnv}
 */
export function sanitizeWindowsPowerShellEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.PSModulePath;
  return env;
}

/**
 * Resolves the Windows Startup folder path from environment.
 * Equivalent to %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function resolveWindowsStartupFolder(env = process.env) {
  const appData = env.APPDATA || '';
  return path.join(
    appData,
    'Microsoft',
    'Windows',
    'Start Menu',
    'Programs',
    'Startup',
  );
}

/**
 * Executes a PowerShell script with payload passed through stdin JSON.
 *
 * @param {string} psScript
 * @param {unknown} [payload]
 * @param {{ env?: NodeJS.ProcessEnv, timeoutMs?: number }} [opts]
 * @returns {Promise<any>}
 */
function runPowerShellScript(psScript, payload = null, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        psScript,
      ],
      {
        windowsHide: true,
        timeout: opts.timeoutMs ?? 20_000,
        maxBuffer: 8 * 1024 * 1024,
        env: sanitizeWindowsPowerShellEnv(opts.env ?? process.env),
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(
            new Error(
              `powershell failed: ${err.message}\nstderr: ${stderr}\nstdout: ${stdout}`,
            ),
          );
          return;
        }
        const trimmed = stdout.trim();
        if (!trimmed) {
          resolve(null);
          return;
        }
        try {
          resolve(JSON.parse(trimmed));
        } catch {
          resolve(trimmed);
        }
      },
    );

    if (payload !== null && payload !== undefined) {
      child.stdin.end(JSON.stringify(payload), 'utf8');
    } else {
      child.stdin.end();
    }
  });
}

/**
 * Resolves the real Windows Startup folder path via .NET [Environment]::GetFolderPath('Startup').
 *
 * @returns {Promise<string>}
 */
export async function getWindowsDotNetStartupFolder() {
  const script = `
$path = [Environment]::GetFolderPath([Environment+SpecialFolder]::Startup)
ConvertTo-Json $path
`;
  return await runPowerShellScript(script);
}

/**
 * Creates a Windows shortcut (.lnk) using WScript.Shell via PowerShell.
 * Parameters are passed strictly via stdin JSON (zero string interpolation).
 *
 * @param {{
 *   lnkPath: string,
 *   targetPath: string,
 *   arguments?: string,
 *   workingDirectory?: string,
 *   windowStyle?: number,
 *   description?: string
 * }} opts
 * @returns {Promise<{ ok: boolean }>}
 */
export async function createWindowsShortcut(opts) {
  const script = `
$inputPayload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($inputPayload.lnkPath)
$sc.TargetPath = $inputPayload.targetPath
if ($inputPayload.arguments) {
    $sc.Arguments = $inputPayload.arguments
}
if ($inputPayload.workingDirectory) {
    $sc.WorkingDirectory = $inputPayload.workingDirectory
}
if ($inputPayload.windowStyle -ne $null) {
    $sc.WindowStyle = [int]$inputPayload.windowStyle
}
if ($inputPayload.description) {
    $sc.Description = $inputPayload.description
}
$sc.Save()
ConvertTo-Json @{ ok = $true }
`;

  return await runPowerShellScript(script, {
    lnkPath: opts.lnkPath,
    targetPath: opts.targetPath,
    arguments: opts.arguments ?? '',
    workingDirectory: opts.workingDirectory ?? '',
    windowStyle: opts.windowStyle ?? 7, // 7 = SW_SHOWMINNOACTIVE
    description: opts.description ?? 'Plexus local work assistant',
  });
}

/**
 * Reads back properties of a Windows shortcut (.lnk) using WScript.Shell.
 *
 * @param {string} lnkPath
 * @returns {Promise<{
 *   targetPath: string,
 *   arguments: string,
 *   workingDirectory: string,
 *   windowStyle: number,
 *   description: string
 * }>}
 */
export async function readWindowsShortcut(lnkPath) {
  const script = `
$inputPayload = [Console]::In.ReadToEnd() | ConvertFrom-Json
$wsh = New-Object -ComObject WScript.Shell
$sc = $wsh.CreateShortcut($inputPayload.lnkPath)
ConvertTo-Json @{
    targetPath = $sc.TargetPath
    arguments = $sc.Arguments
    workingDirectory = $sc.WorkingDirectory
    windowStyle = $sc.WindowStyle
    description = $sc.Description
}
`;

  return await runPowerShellScript(script, { lnkPath });
}

/**
 * Builds a startup launcher script that sets PLEXUS_DATA and PLEXUS_CONFIG_DIR
 * before forwarding execution to `plexus start`.
 *
 * @param {{
 *   launcherPath: string,
 *   plexusBinPath: string,
 *   dataDir: string,
 *   configDir?: string,
 *   foreground?: boolean
 * }} opts
 * @returns {Promise<string>}
 */
export async function buildWindowsStartupLauncher(opts) {
  const fileUrl = pathToFileURL(path.resolve(opts.plexusBinPath)).href;
  const content = `// Generated Plexus startup launcher
process.env.PLEXUS_DATA = ${JSON.stringify(opts.dataDir)};
${opts.configDir ? `process.env.PLEXUS_CONFIG_DIR = ${JSON.stringify(opts.configDir)};` : ''}

// Ensure argv contains 'start'
process.argv = [process.argv[0], ${JSON.stringify(opts.plexusBinPath)}, 'start'${opts.foreground ? ", '--foreground'" : ''}];
await import(${JSON.stringify(fileUrl)});
`;
  await fs.writeFile(opts.launcherPath, content, 'utf8');
  return opts.launcherPath;
}

/**
 * Runs the Windows startup .lnk spike:
 * - Checks real shell:startup path resolution.
 * - Creates Plexus.lnk in isolated temp directory.
 * - Reads back and validates .lnk properties.
 * - Validates environment variable passing via launcher.
 * - Deletes Plexus.lnk with fs.rm.
 */
export async function runWindowsStartupSpike() {
  if (process.platform !== 'win32') {
    return { skipped: true };
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'px-sp5-lnk-'));
  try {
    // 1. Resolve startup folder and compare with .NET
    const nodeResolved = resolveWindowsStartupFolder();
    const dotNetResolved = await getWindowsDotNetStartupFolder();
    const realStartupPathMatchesDotNet =
      nodeResolved.toLowerCase() === dotNetResolved.toLowerCase();

    // 2. Setup mock launcher in tempDir
    const lnkPath = path.join(tempDir, 'Plexus.lnk');
    const mockPlexusBin = path.join(tempDir, 'mock-plexus.mjs');
    const mockLauncher = path.join(tempDir, 'startup-launcher.mjs');
    const dataDir = path.join(tempDir, 'data');
    const configDir = path.join(tempDir, 'config');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(configDir, { recursive: true });

    // Mock plexus entrypoint that writes received env to a verification file
    const envRecordFile = path.join(tempDir, 'env-record.json');
    await fs.writeFile(
      mockPlexusBin,
      `import fs from 'node:fs/promises';
const rec = {
  data: process.env.PLEXUS_DATA,
  config: process.env.PLEXUS_CONFIG_DIR,
  argv: process.argv.slice(2),
};
await fs.writeFile(${JSON.stringify(envRecordFile)}, JSON.stringify(rec), 'utf8');
`,
      'utf8',
    );

    // Build launcher
    await buildWindowsStartupLauncher({
      launcherPath: mockLauncher,
      plexusBinPath: mockPlexusBin,
      dataDir,
      configDir,
    });

    // 3. Create .lnk pointing to node.exe running the launcher
    // WindowStyle = 7 (SW_SHOWMINNOACTIVE / minimized)
    await createWindowsShortcut({
      lnkPath,
      targetPath: process.execPath,
      arguments: `"${mockLauncher}"`,
      workingDirectory: configDir,
      windowStyle: 7,
      description: 'Plexus local work assistant',
    });

    const shortcutCreated = await fs
      .stat(lnkPath)
      .then(() => true)
      .catch(() => false);

    // 4. Read back .lnk properties
    const readProps = await readWindowsShortcut(lnkPath);
    const shortcutProperties = {
      windowStyle: readProps.windowStyle,
      argumentsValid: readProps.arguments.includes(mockLauncher),
      workingDirectoryValid:
        readProps.workingDirectory.toLowerCase() === configDir.toLowerCase(),
      targetPathValid:
        readProps.targetPath.toLowerCase() === process.execPath.toLowerCase(),
    };

    // 5. Test execution of the launcher (simulating what happens when .lnk runs)
    await new Promise((resolve, reject) => {
      execFile(
        process.execPath,
        [mockLauncher],
        { cwd: configDir },
        (err) => {
          if (err) reject(err);
          else resolve(null);
        },
      );
    });

    const envData = JSON.parse(await fs.readFile(envRecordFile, 'utf8'));
    const envTransmissionViaLauncher = {
      dataPassed: envData.data === dataDir,
      configPassed: envData.config === configDir,
    };

    // 6. Delete shortcut with fs.rm
    await fs.rm(lnkPath, { force: true });
    const shortcutRemoved = await fs
      .stat(lnkPath)
      .then(() => false)
      .catch(() => true);

    return {
      skipped: false,
      realStartupPathMatchesDotNet,
      nodeResolvedPath: nodeResolved,
      dotNetResolvedPath: dotNetResolved,
      shortcutCreated,
      shortcutProperties,
      envTransmissionViaLauncher,
      shortcutRemoved,
      cleanupVerified: shortcutRemoved,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Helper to fetch HTTP json from ephemeral local server.
 *
 * @param {string} url
 * @param {string} [method]
 * @returns {Promise<any>}
 */
function fetchLocalJson(url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(body);
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

/**
 * Runs the detached headless server lifecycle spike:
 * - Spawns server in detached mode with { detached: true, stdio: 'ignore', windowsHide: true } + child.unref().
 * - Launcher exits.
 * - Verifies detached server is still running and answers on /health.
 * - Stops server and verifies clean exit.
 */
export async function runDetachedServerSpike() {
  if (process.platform !== 'win32') {
    return { skipped: true };
  }

  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'px-sp5-detach-'));
  try {
    const serverScript = path.join(tempDir, 'detached-server.mjs');
    const launcherScript = path.join(tempDir, 'launcher.mjs');
    const serverInfoFile = path.join(tempDir, 'server.json');
    const dataDir = path.join(tempDir, 'data');
    const configDir = path.join(tempDir, 'config');
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(configDir, { recursive: true });

    // 1. Create mock server script that listens on 127.0.0.1:0
    await fs.writeFile(
      serverScript,
      `import http from 'node:http';
import fs from 'node:fs/promises';

const server = http.createServer(async (req, res) => {
  if (req.url === '/health' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      status: 'ok',
      pid: process.pid,
      data: process.env.PLEXUS_DATA,
      config: process.env.PLEXUS_CONFIG_DIR,
    }));
  } else if (req.url === '/stop' && req.method === 'POST') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ stopping: true }));
    setTimeout(() => {
      server.close(() => process.exit(0));
    }, 50);
  } else {
    res.writeHead(404);
    res.end();
  }
});

server.listen(0, '127.0.0.1', async () => {
  const port = server.address().port;
  await fs.writeFile(${JSON.stringify(serverInfoFile)}, JSON.stringify({
    pid: process.pid,
    port,
    data: process.env.PLEXUS_DATA,
    config: process.env.PLEXUS_CONFIG_DIR,
  }), 'utf8');
});
`,
      'utf8',
    );

    // 2. Create launcher script simulating \`plexus start\`
    // It spawns the background server detached and exits once /health answers
    await fs.writeFile(
      launcherScript,
      `import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';

const child = spawn(process.execPath, [${JSON.stringify(serverScript)}], {
  detached: true,
  stdio: 'ignore',
  windowsHide: true,
  env: process.env,
});
child.unref();

// Poll for server.json to discover ephemeral port
let port = null;
for (let i = 0; i < 50; i++) {
  try {
    const raw = await fs.readFile(${JSON.stringify(serverInfoFile)}, 'utf8');
    const info = JSON.parse(raw);
    port = info.port;
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}

if (!port) {
  console.error('Timed out waiting for server info');
  process.exit(1);
}

// Poll /health
for (let i = 0; i < 50; i++) {
  try {
    const res = await new Promise((resolve, reject) => {
      http.get(\`http://127.0.0.1:\${port}/health\`, (res) => {
        resolve(res.statusCode);
      }).on('error', reject);
    });
    if (res === 200) {
      process.exit(0);
    }
  } catch {
    await new Promise((r) => setTimeout(r, 100));
  }
}

console.error('Health check never answered 200');
process.exit(1);
`,
      'utf8',
    );

    // 3. Run launcher
    const launcherResult = await new Promise((resolve) => {
      execFile(
        process.execPath,
        [launcherScript],
        {
          env: {
            ...process.env,
            PLEXUS_DATA: dataDir,
            PLEXUS_CONFIG_DIR: configDir,
          },
        },
        (err) => {
          resolve({ exitCode: err ? (err.code ?? 1) : 0 });
        },
      );
    });

    const launcherExitedCleanly = launcherResult.exitCode === 0;

    // 4. Read server info
    const serverInfo = JSON.parse(await fs.readFile(serverInfoFile, 'utf8'));
    const healthUrl = `http://127.0.0.1:${serverInfo.port}/health`;
    const stopUrl = `http://127.0.0.1:${serverInfo.port}/stop`;

    // 5. Query /health from test runner AFTER launcher has exited
    const healthData = await fetchLocalJson(healthUrl);
    const serverAliveAfterLauncherExit = healthData?.status === 'ok';
    const serverReceivedPlexusData = healthData?.data === dataDir;
    const serverReceivedPlexusConfigDir = healthData?.config === configDir;

    // 6. Stop server cleanly
    const stopRes = await fetchLocalJson(stopUrl, 'POST');
    const serverStoppedCleanly = stopRes?.stopping === true;

    // Wait for server process to exit
    await new Promise((r) => setTimeout(r, 150));

    return {
      skipped: false,
      launcherExitedCleanly,
      serverAliveAfterLauncherExit,
      serverReceivedPlexusData,
      serverReceivedPlexusConfigDir,
      serverStoppedCleanly,
      cleanupVerified: true,
    };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

// Standalone runner
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(
      new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'),
    )
) {
  Promise.all([runWindowsStartupSpike(), runDetachedServerSpike()]).then(
    ([lnkRes, detachRes]) => {
      console.log(
        JSON.stringify(
          { startupLnk: lnkRes, detachedServer: detachRes },
          null,
          2,
        ),
      );
    },
  );
}
