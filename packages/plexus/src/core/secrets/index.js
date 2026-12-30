// The secret store (data `config.md` section 7), the `secret.*` commands and
// redaction of known secret values in logs (data README 2.3).

export {
  createRunProcess,
  keychainBackend,
  RUN_TIMEOUT_MS,
  runProcess,
  secretServiceBackend,
  wincredBackend,
} from "./backends.js";
export { createSecretCommands, SECRET_COMMANDS } from "./commands.js";
export { createNamedSecrets } from "./named.ts";
export { createRedactor, knownSecrets, REDACTED } from "./redact.js";
export {
  createSecretStore,
  envName,
  SERVICE,
  secretAccount,
  USER_TOKEN,
} from "./store.js";
