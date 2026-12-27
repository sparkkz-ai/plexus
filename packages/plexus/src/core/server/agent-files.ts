// The runtime's permission files and skills, kept current at start-up and
// after a change of configuration.

import { installedPackages, loadResolver } from "../assembler/assembly.js";
import type { Folders } from "./folders.ts";
import type { Setup } from "./options.ts";
import { syncAgentFiles } from "./plugins.js";
import type { Services } from "./services.ts";
import { errorText } from "./startup-error.ts";

export function createAgentFiles(
  { dataDir, configDir, log }: Setup,
  { state, now, layers }: Folders,
  { supervisor, permissionsFor }: Services,
) {
  let failures: string[] = [];

  /** The skills of the packages installed now, or those read at start-up. */
  async function freshSkills() {
    try {
      now.packages = await installedPackages(dataDir, now.plexus, log);
      const { packages, plexus } = now;
      return (
        await loadResolver({ configDir, packages, log, plexus })
      ).skills();
    } catch (err) {
      log(`reloading packages and skills: ${errorText(err)}`, err);
      return layers.skills();
    }
  }

  return {
    /** What the last write could not do, for doctor `plugin_state`. */
    failures: () => failures,

    /** With `reload`, after reading the packages and skills again. */
    async write({ reload = true } = {}) {
      const runtime = `runtime-${now.plexus.runtime}`;
      if (
        !supervisor.has(runtime) ||
        supervisor.state(runtime).state !== "ready"
      ) {
        return;
      }
      failures = await syncAgentFiles({
        dataDir,
        runtime,
        state,
        plugins: supervisor,
        permissionsFor,
        skills: reload ? await freshSkills() : layers.skills(),
        log,
      });
    },
  };
}

export type AgentFiles = ReturnType<typeof createAgentFiles>;
