// The event relay: the `emit` hook the plugin supervisor and the package
// commands report through. An event emitted while a command's handler runs
// belongs to that command and is appended in its transaction (API README
// 4.3); any other event is a change the server made on its own.

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * @typedef {{ type: string, data: Record<string, any> }} RelayedEvent
 *
 * @typedef {object} EventRelay
 * @property {(event: RelayedEvent) => void} emit
 * @property {<T>(fn: () => T | Promise<T>) => Promise<{ value: T, events: RelayedEvent[] }>} capture
 *   Runs `fn` and collects the events it emits. When `fn` throws, they go
 *   to `outside`.
 */

/**
 * @param {{ outside: (event: RelayedEvent) => void }} options Receives the
 *   events no successful command claims.
 * @returns {EventRelay}
 */
export function createEventRelay(options) {
  /** @type {AsyncLocalStorage<{ events: RelayedEvent[], open: boolean }>} */
  const als = new AsyncLocalStorage();
  return {
    emit(event) {
      const store = als.getStore();
      if (store?.open) store.events.push(event);
      else options.outside(event);
    },
    async capture(fn) {
      const store = { events: /** @type {RelayedEvent[]} */ ([]), open: true };
      try {
        const value = await als.run(store, fn);
        return { value, events: store.events };
      } catch (err) {
        for (const e of store.events) options.outside(e);
        throw err;
      } finally {
        store.open = false;
      }
    },
  };
}
