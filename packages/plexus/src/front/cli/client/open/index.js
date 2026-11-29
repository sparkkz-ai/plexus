// `plexus open` (cli.md section 6): reads the user token from the OS secret
// store, asks the server for a pairing link and opens it in the default
// browser. The link is never printed.

import { exitCode } from "../../../../core/registry/index.js";
import {
  createSecretStore,
  USER_TOKEN,
} from "../../../../core/secrets/index.js";
import { openerFor } from "../../../../core/server/commands/index.js";
import { dataDir } from "../../folders.js";
import { callCommand, findServer, NOT_RUNNING } from "../../server.js";

/**
 * The CLI's dependencies plus the ones only `open` uses.
 * @typedef {import("../../index.js").Deps & {
 *   dataFlag?: string,
 *   secrets?: { get(account: string): Promise<string | null> },
 * }} OpenDeps
 */

/**
 * @param {Record<string, unknown>} _input
 * @param {OpenDeps} d
 * @returns {Promise<number>}
 */
export async function runOpen(_input, d) {
  const data = await dataDir({ ...d, flag: d.dataFlag });
  const server = await findServer(data);
  if (!server) {
    d.stderr.write(`plexus: unavailable: ${NOT_RUNNING}\n`);
    return exitCode("unavailable");
  }
  const secrets =
    d.secrets ??
    createSecretStore({
      platform: /** @type {NodeJS.Platform} */ (d.platform),
      env: d.env,
    });
  const token = await secrets.get(USER_TOKEN).catch(() => null);
  if (!token) {
    d.stderr.write(
      "plexus: forbidden: No user token in the OS secret store. Run: plexus init\n",
    );
    return exitCode("forbidden");
  }
  let reply;
  try {
    reply = await callCommand(server.port, "auth.pairingLink", {}, token);
  } catch {
    d.stderr.write(`plexus: unavailable: ${NOT_RUNNING}\n`);
    return exitCode("unavailable");
  }
  const env = reply.json;
  if (env?.ok !== true) {
    const code = env?.error?.code ?? "internal";
    d.stderr.write(`plexus: ${code}: ${env?.error?.message ?? ""}\n`);
    return exitCode(code);
  }
  const [file, args] = openerFor(d.platform, env.result.url);
  try {
    await d.execFile(file, args);
  } catch {
    d.stderr.write("plexus: internal: The browser could not be opened.\n");
    return exitCode("internal");
  }
  return 0;
}
