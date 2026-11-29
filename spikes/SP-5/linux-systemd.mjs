/**
 * Stubs for SP-5 Linux systemd spike.
 */

export function generateSystemdServiceUnit(opts) {
  const {
    description,
    nodePath,
    plexusBinPath,
    dataDir,
    configDir,
    foreground = true,
  } = opts;

  return `[Unit]
Description=${description}

[Service]
Type=exec
Environment="PLEXUS_DATA=${dataDir}"
Environment="PLEXUS_CONFIG_DIR=${configDir}"
ExecStart=${nodePath} ${plexusBinPath} start${foreground ? ' --foreground' : ''}
Restart=no

[Install]
WantedBy=default.target
`;
}

export async function runLinuxSystemdSpike() {
  if (process.platform !== 'linux') {
    return { skipped: true };
  }
  return { skipped: false };
}
