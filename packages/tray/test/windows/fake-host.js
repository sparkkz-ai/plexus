// A fake of the Electron calls the tray windows use: `BrowserWindow`, its
// `webContents` (navigation events, window-open handler) and the session's
// `webRequest` hooks, with the same call shapes as Electron, plus helpers
// that play a request, a response or a navigation through them.

/**
 * @typedef {object} FakeSession
 * @property {{ onBeforeSendHeaders(fn: Function): void, onHeadersReceived(fn: Function): void }} webRequest
 * @property {(fn: Function) => void} setPermissionRequestHandler
 * @property {(fn: Function) => void} setPermissionCheckHandler
 * @property {Function | null} check
 * @property {Function | null} before
 * @property {Function | null} received
 * @property {Function | null} permission
 */

/** @param {Record<string, any[]>} map @param {string} key @param {any} value */
function add(map, key, value) {
  if (!map[key]) map[key] = [];
  map[key].push(value);
}

/** @returns {FakeSession} */
function fakeSession() {
  /** @type {FakeSession} */
  const s = {
    before: null,
    received: null,
    permission: null,
    check: null,
    webRequest: {
      onBeforeSendHeaders(fn) {
        s.before = fn;
      },
      onHeadersReceived(fn) {
        s.received = fn;
      },
    },
    setPermissionRequestHandler(fn) {
      s.permission = fn;
    },
    setPermissionCheckHandler(fn) {
      s.check = fn;
    },
  };
  return s;
}

export function createFakeHost() {
  /** @type {Map<string, FakeSession>} */
  const sessions = new Map();
  /** @type {any[]} */
  const windows = [];
  /** @type {string[]} */
  const external = [];

  /** @param {any} options */
  const createWindow = (options) => {
    const partition = options?.webPreferences?.partition ?? "";
    let session = sessions.get(partition);
    if (!session) {
      session = fakeSession();
      sessions.set(partition, session);
    }
    /** @type {Record<string, Function[]>} */
    const winEvents = {};
    /** @type {Record<string, Function[]>} */
    const wcEvents = {};
    let destroyed = false;
    const win = {
      options: structuredClone(options),
      title: options?.title ?? "",
      /**
       * The page sets its own title; Electron applies it unless
       * `page-title-updated` is prevented.
       * @param {string} title
       */
      pageTitle(title) {
        let prevented = false;
        const e = {
          preventDefault() {
            prevented = true;
          },
        };
        for (const fn of winEvents["page-title-updated"] ?? []) {
          fn(e, title);
        }
        if (!prevented) win.title = title;
      },
      /** @type {string[]} */
      loaded: [],
      focused: 0,
      shown: 0,
      /** @type {Function | null} */
      openHandler: null,
      /** @param {string} url */
      loadURL(url) {
        win.loaded.push(url);
        return Promise.resolve();
      },
      focus() {
        win.focused += 1;
      },
      show() {
        win.shown += 1;
      },
      close() {
        if (destroyed) return;
        destroyed = true;
        for (const fn of winEvents.closed ?? []) fn();
      },
      isDestroyed: () => destroyed,
      /** @param {string} event @param {Function} fn */
      on(event, fn) {
        add(winEvents, event, fn);
        return win;
      },
      webContents: {
        id: windows.length + 1,
        session,
        /** @param {Function} fn */
        setWindowOpenHandler(fn) {
          win.openHandler = fn;
        },
        /** @param {string} event @param {Function} fn */
        on(event, fn) {
          add(wcEvents, event, fn);
          return win.webContents;
        },
      },
      /**
       * Plays a navigation through `will-navigate` (or `will-redirect`).
       * @param {string} url
       * @param {"will-navigate" | "will-redirect"} [event]
       * @returns {boolean} Whether the navigation was prevented.
       */
      navigate(url, event = "will-navigate") {
        let prevented = false;
        const e = {
          url,
          preventDefault() {
            prevented = true;
          },
        };
        for (const fn of wcEvents[event] ?? []) fn(e, url);
        return prevented;
      },
      /** @param {string} url @returns {any} The handler's answer. */
      open(url) {
        return win.openHandler?.({ url, disposition: "new-window" });
      },
    };
    windows.push(win);
    return win;
  };

  const host = {
    windows,
    external,
    sessions,
    createWindow,
    /**
     * The work area `pointerArea` answers; null when it cannot be read.
     * @type {{ x: number, y: number, width: number, height: number } | null}
     */
    area: null,
    pointerArea: () => host.area,
    /** @param {string} url */
    async openExternal(url) {
      external.push(url);
    },
    /**
     * Plays a request through the session's `onBeforeSendHeaders`.
     * @param {FakeSession} session
     * @param {{ url: string, method?: string, requestHeaders?: Record<string, string> }} details
     * @returns {Promise<{ cancel?: boolean, requestHeaders?: Record<string, string> }>}
     */
    send(session, details) {
      return new Promise((resolve) => {
        if (!session.before) {
          resolve({ requestHeaders: details.requestHeaders ?? {} });
          return;
        }
        session.before(
          {
            method: "GET",
            requestHeaders: {},
            resourceType: "xhr",
            ...details,
          },
          resolve,
        );
      });
    },
    /**
     * Plays a response through the session's `onHeadersReceived`.
     * @param {FakeSession} session
     * @param {{ url: string, method?: string, statusCode?: number, webContentsId?: number, responseHeaders?: Record<string, string[]> }} details
     * @returns {Promise<{ cancel?: boolean, responseHeaders?: Record<string, string[]> }>}
     */
    receive(session, details) {
      return new Promise((resolve) => {
        if (!session.received) {
          resolve({ responseHeaders: details.responseHeaders ?? {} });
          return;
        }
        session.received(
          { method: "GET", statusCode: 200, responseHeaders: {}, ...details },
          resolve,
        );
      });
    },
    /**
     * Asks the session's synchronous permission check handler.
     * @param {FakeSession} session
     * @param {string} permission
     * @returns {boolean | null} null when no handler is set.
     */
    check(session, permission) {
      return session.check ? session.check({}, permission, "", {}) : null;
    },
    /**
     * Asks the session's permission handler.
     * @param {FakeSession} session
     * @param {string} permission
     * @returns {Promise<boolean | null>} null when no handler is set.
     */
    permission(session, permission) {
      return new Promise((resolve) => {
        if (!session.permission) {
          resolve(null);
          return;
        }
        session.permission({}, permission, resolve, {});
      });
    },
  };
  return host;
}
