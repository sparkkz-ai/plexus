/**
 * Stubs for SP-5 Windows startup lnk spike.
 */

export function sanitizeWindowsPowerShellEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  delete env.PSModulePath;
  return env;
}

export function resolveWindowsStartupFolder(env = process.env) {
  const appData = env.APPDATA || '';
  return `${appData}\\Microsoft\\Windows\\Start Menu\\Programs\\Startup`;
}

export async function createWindowsShortcut(_opts) {
  throw new Error('Not implemented');
}

export async function readWindowsShortcut(_lnkPath) {
  throw new Error('Not implemented');
}

export async function buildWindowsStartupLauncher(_opts) {
  throw new Error('Not implemented');
}

export async function runWindowsStartupSpike() {
  if (process.platform !== 'win32') {
    return { skipped: true };
  }
  throw new Error('Not implemented');
}

export async function runDetachedServerSpike() {
  if (process.platform !== 'win32') {
    return { skipped: true };
  }
  throw new Error('Not implemented');
}
