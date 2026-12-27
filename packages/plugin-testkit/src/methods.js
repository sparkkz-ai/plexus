// Methods of each interface with their params and result schemas
// (host.md, runtime.md, integration.md and their schemas), and the
// capability that makes a group absent.

/**
 * @typedef {{params?: string, result?: string, group?: string}} MethodInfo
 */

/** @type {Record<string, Record<string, MethodInfo>>} */
export const INTERFACE_METHODS = Object.freeze({
  host: {
    spawn: { params: "spawnParams", result: "spawnResult", group: "spawn" },
    send: { params: "sendParams", group: "wake" },
    focus: { params: "focusParams", result: "focusResult" },
    release: { params: "releaseParams" },
    list: { result: "listResult" },
    whoami: { params: "whoamiParams", result: "whoamiResult" },
  },
  runtime: {
    model: { params: "modelParams", result: "modelResult" },
    launch: { params: "launchParams", result: "launchResult" },
    permissions: { params: "permissionsParams", result: "permissionsResult" },
    installSkills: {
      params: "installSkillsParams",
      result: "installSkillsResult",
    },
  },
  integration: {
    "refs.parse": {
      params: "refsParseParams",
      result: "refsParseResult",
      group: "refs",
    },
    "refs.get": {
      params: "refsGetParams",
      result: "refsGetResult",
      group: "refs",
    },
    "refs.watch": {
      params: "refsWatchParams",
      result: "refsWatchResult",
      group: "watch",
    },
    poll: { params: "pollParams", result: "pollResult", group: "poll" },
    "actions.list": { result: "actionsListResult", group: "actions" },
    "actions.validate": {
      params: "draft",
      result: "validateResult",
      group: "actions",
    },
    "actions.preview": {
      params: "draft",
      result: "previewResult",
      group: "actions",
    },
    "actions.send": {
      params: "sendParams",
      result: "sendResult",
      group: "actions",
    },
  },
});

/** Result schemas of the common methods (README 4.4). */
export const COMMON_RESULTS = Object.freeze({
  describe: "protocol.schema.json#/$defs/describeResult",
  init: "protocol.schema.json#/$defs/ok",
  ping: "protocol.schema.json#/$defs/ok",
  shutdown: "protocol.schema.json#/$defs/ok",
});

/**
 * The result schema reference for a method of an interface, if any.
 * @param {string} iface @param {string} method
 * @returns {string | undefined}
 */
export function resultSchema(iface, method) {
  if (method in COMMON_RESULTS) {
    return COMMON_RESULTS[/** @type {keyof typeof COMMON_RESULTS} */ (method)];
  }
  const info = INTERFACE_METHODS[iface]?.[method];
  return info?.result
    ? `${iface}.schema.json#/$defs/${info.result}`
    : undefined;
}

/**
 * Methods whose capability group the plugin declares absent (P6).
 * Integration: `refs`, `poll`, `actions` false (integration.md). Host:
 * `spawn: none` and `wake: none` (host.md 2.1, 3; contract test H5).
 * @param {string} iface @param {any} capabilities
 * @returns {string[]}
 */
export function absentMethods(iface, capabilities) {
  if (!capabilities || typeof capabilities !== "object") return [];
  const methods = INTERFACE_METHODS[iface] ?? {};
  return Object.entries(methods)
    .filter(([, info]) => {
      if (!info.group) return false;
      const value = capabilities[info.group];
      if (iface === "integration") return value === false;
      if (iface === "host") return value === "none";
      return false;
    })
    .map(([name]) => name);
}
