/**
 * Stubs for SP-5 macOS launchctl spike.
 */

export function generateLaunchdPlist(opts) {
  const {
    label,
    nodePath,
    plexusBinPath,
    dataDir,
    configDir,
    foreground = true,
  } = opts;

  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${label}</string>
    <key>ProgramArguments</key>
    <array>
        <string>${nodePath}</string>
        <string>${plexusBinPath}</string>
        <string>start</string>${foreground ? '\n        <string>--foreground</string>' : ''}
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <false/>
    <key>EnvironmentVariables</key>
    <dict>
        <key>PLEXUS_DATA</key>
        <string>${dataDir}</string>
        <key>PLEXUS_CONFIG_DIR</key>
        <string>${configDir}</string>
    </dict>
</dict>
</plist>`;
}

export function resolveMacosUid() {
  if (typeof process.getuid === 'function') {
    return process.getuid();
  }
  return 501;
}

export async function runMacosLaunchctlSpike() {
  if (process.platform !== 'darwin') {
    return { skipped: true };
  }
  return { skipped: false };
}
