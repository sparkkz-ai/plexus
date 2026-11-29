/**
 * @typedef {Object} SecretStore
 * @property {(name: string) => string | undefined} get Retrieves a secret value by name.
 * @property {(name: string, value: string) => void} set Stores a secret value by name.
 * @property {(name: string) => boolean} delete Deletes a secret by name.
 * @property {() => string[]} list Returns an array of all secret names.
 * @property {(name: string) => boolean} has Checks if a secret exists by name.
 * @property {() => Record<string, string>} snapshot Returns a plain object copy of all secrets.
 */

/**
 * Creates an in-memory secret store with zero OS keychain calls.
 *
 * @param {Record<string, string>} [initial={}]
 * @returns {SecretStore}
 */
export function createMemorySecretStore(initial = {}) {
  const store = new Map();

  if (initial && typeof initial === "object") {
    for (const [key, val] of Object.entries(initial)) {
      store.set(key, String(val));
    }
  }

  return {
    get(name) {
      return store.get(name);
    },
    set(name, value) {
      store.set(name, String(value));
    },
    delete(name) {
      return store.delete(name);
    },
    list() {
      return Array.from(store.keys());
    },
    has(name) {
      return store.has(name);
    },
    snapshot() {
      /** @type {Record<string, string>} */
      const snap = {};
      for (const [k, v] of store.entries()) {
        snap[k] = v;
      }
      return snap;
    },
  };
}
