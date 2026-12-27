// The tray's windows (ux/tray.md sections 3 to 5 and 9): Open in app window,
// and the approval and proposal windows, which load the dashboard's own
// `#/action/<id>` and `#/proposal/<id>` routes from the local server
// (SCR-094), so the exact content, the hash check, Enter and the protected
// file confirm are the dashboard's. Electron stays behind `host`.
//
// Every window is sandboxed, isolated and without Node or a preload, so its
// page can reach nothing but the web. The page never holds the user token:
// the main process adds `Authorization` and `X-Plexus-Client: tray` to the
// window's `/api/*` requests to the discovered server's loopback origin, and
// nowhere else. It also puts its own Content-Security-Policy on every
// response, keeps navigation on that origin and opens no new window.

/** The session the windows share; in memory, so nothing is written. */
export const PARTITION = "plexus-tray";

/** The policy put on every response the windows get. */
export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Window sizes (sections 4 and 5). */
const SIZES = {
  app: { width: 1200, height: 800, minWidth: 480, minHeight: 480 },
  approval: { width: 560, height: 640, minWidth: 420, minHeight: 480 },
  proposal: { width: 640, height: 640, minWidth: 480, minHeight: 480 },
};

const TITLES = {
  app: "Plexus",
  approval: "Approve outward action",
  proposal: "Config proposal",
};

/**
 * @typedef {object} HostWindow The calls the tray makes on a `BrowserWindow`.
 * @property {(url: string) => Promise<unknown>} loadURL
 * @property {() => void} focus
 * @property {() => void} show
 * @property {() => void} close
 * @property {() => boolean} isDestroyed
 * @property {(event: "closed" | "page-title-updated", fn: (e?: any) => void) => unknown} on
 * @property {any} webContents
 *
 * @typedef {object} Host The Electron side.
 * @property {(options: any) => HostWindow} createWindow `new BrowserWindow(options)`.
 * @property {(url: string) => Promise<unknown> | unknown} openExternal
 * @property {() => Area | null} [pointerArea] The work area of the display
 *   the pointer is on, where a new window opens.
 *
 * @typedef {{ x: number, y: number, width: number, height: number }} Area
 *
 * @typedef {object} WindowsDeps
 * @property {Pick<ReturnType<typeof import("../main/tray.js").createTray>, "origin" | "authHeaders" | "notSignedIn">} tray
 * @property {Host} host
 * @property {(line: string) => void} log
 * @property {(action: WindowAction) => void} [onAction] Called when a
 *   window's Approve, Apply or Reject was accepted by the server.
 *
 * @typedef {object} WindowAction
 * @property {"outbox.approve" | "config.applyProposal" | "config.rejectProposal"} name
 * @property {string} id The action or proposal.
 */

/** The commands whose success in a window is told in a notification. */
const NOTIFIED = new Set([
  "outbox.approve",
  "config.applyProposal",
  "config.rejectProposal",
]);

/** The Electron calls as a `Host`. @param {any} electron */
export function fromElectron(electron) {
  return {
    /** @param {any} options */
    createWindow: (options) => new electron.BrowserWindow(options),
    /** @param {string} url */
    openExternal: (url) => electron.shell.openExternal(url),
    pointerArea: () => {
      const s = electron.screen;
      return s.getDisplayNearestPoint(s.getCursorScreenPoint()).workArea;
    },
  };
}

/** The origin of a URL, or null. @param {string} url */
function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/**
 * A copy of `headers` without the names in `drop` (any case).
 * @template T
 * @param {Record<string, T>} headers
 * @param {string[]} drop Lower case.
 */
function without(headers, drop) {
  /** @type {Record<string, T>} */
  const out = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (!drop.includes(name.toLowerCase())) out[name] = value;
  }
  return out;
}

/**
 * The position that centres a window of `size` in `area`, or nothing when
 * the area is unknown.
 * @param {Area | null | undefined} area
 * @param {{ width: number, height: number }} size
 */
export function centred(area, size) {
  if (!area) return {};
  const width = Math.min(size.width, area.width);
  const height = Math.min(size.height, area.height);
  return {
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
  };
}

/** @param {WindowsDeps} d */
export function createWindows(d) {
  /** @type {Map<string, HostWindow>} */
  const open = new Map();
  /** The window key of each page, by `webContents.id`. @type {Map<number, string>} */
  const owners = new Map();
  const hooked = new WeakSet();

  /** @param {string} url */
  const external = (url) => {
    if (!/^https?:\/\//i.test(url)) return;
    Promise.resolve(d.host.openExternal(url)).catch((err) =>
      d.log(`tray: open ${url}: ${err instanceof Error ? err.message : err}`),
    );
  };

  /** @param {any} details An `onHeadersReceived` response. */
  const accepted = (details) => {
    if (
      !d.onAction ||
      details.method !== "POST" ||
      details.statusCode !== 200
    ) {
      return;
    }
    if (!d.tray.authHeaders(details.url)) return;
    const name = /^\/api\/cmd\/([\w.]+)$/.exec(
      new URL(details.url).pathname,
    )?.[1];
    const key = owners.get(details.webContentsId);
    if (!name || !NOTIFIED.has(name) || !key?.includes(":")) return;
    d.onAction({
      name: /** @type {WindowAction["name"]} */ (name),
      id: key.slice(key.indexOf(":") + 1),
    });
  };

  /** @param {any} session */
  const hook = (session) => {
    if (hooked.has(session)) return;
    hooked.add(session);
    session.webRequest.onBeforeSendHeaders(
      (
        /** @type {any} */ details,
        /** @type {(r: any) => void} */ callback,
      ) => {
        const auth = d.tray.authHeaders(details.url);
        if (!auth) {
          callback({ requestHeaders: details.requestHeaders });
          return;
        }
        callback({
          requestHeaders: {
            ...without(
              details.requestHeaders,
              Object.keys(auth).map((k) => k.toLowerCase()),
            ),
            ...auth,
          },
        });
      },
    );
    session.webRequest.onHeadersReceived(
      (
        /** @type {any} */ details,
        /** @type {(r: any) => void} */ callback,
      ) => {
        if (details.statusCode === 401 && d.tray.authHeaders(details.url)) {
          d.tray.notSignedIn();
        }
        accepted(details);
        callback({
          responseHeaders: {
            ...without(details.responseHeaders, ["content-security-policy"]),
            "Content-Security-Policy": [CSP],
          },
        });
      },
    );
    session.setPermissionRequestHandler(
      (
        /** @type {unknown} */ _wc,
        /** @type {unknown} */ _permission,
        /** @type {(ok: boolean) => void} */ callback,
      ) => callback(false),
    );
    session.setPermissionCheckHandler(() => false);
  };

  /**
   * Opens the window for `key`, or brings it to the front.
   * @param {string} key
   * @param {"app" | "approval" | "proposal"} kind
   * @param {string} route The path and hash on the server's origin.
   * @returns {HostWindow | null}
   */
  const show = (key, kind, route) => {
    const origin = d.tray.origin();
    if (!origin) return null;
    const existing = open.get(key);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return existing;
    }
    /** @type {Area | null} */
    let area = null;
    try {
      area = d.host.pointerArea?.() ?? null;
    } catch {
      area = null;
    }
    const win = d.host.createWindow({
      ...SIZES[kind],
      ...centred(area, SIZES[kind]),
      resizable: true,
      title: TITLES[kind],
      show: true,
      webPreferences: {
        partition: PARTITION,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
      },
    });
    open.set(key, win);
    const contentsId = win.webContents.id;
    if (contentsId !== undefined) owners.set(contentsId, key);
    win.on("closed", () => {
      if (open.get(key) === win) open.delete(key);
      if (contentsId !== undefined) owners.delete(contentsId);
    });
    win.on("page-title-updated", (/** @type {any} */ e) => e.preventDefault());
    const wc = win.webContents;
    hook(wc.session);
    /** @param {any} event @param {string} [url] */
    const guard = (event, url) => {
      const target = url ?? event?.url ?? "";
      if (originOf(target) === origin) return;
      event.preventDefault();
      external(target);
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    wc.setWindowOpenHandler((/** @type {{ url: string }} */ { url }) => {
      if (originOf(url) === origin) {
        // Open in dashboard: the app window shows the route, and a small
        // window that handed it over closes once this handler has returned.
        const app = navigateApp(url.slice(origin.length));
        if (app && app !== win) {
          setTimeout(() => {
            if (!win.isDestroyed()) win.close();
          }, 0);
        }
      } else {
        external(url);
      }
      return { action: "deny" };
    });
    void Promise.resolve(win.loadURL(`${origin}${route}`)).catch((err) =>
      d.log(`tray: window: ${err instanceof Error ? err.message : err}`),
    );
    win.focus();
    return win;
  };

  /**
   * Shows `route` in the app window: a hash change in an open one (so a
   * popup route opens over the screen it shows), or a new window.
   * @param {string} route
   */
  const navigateApp = (route) => {
    const origin = d.tray.origin();
    const app = open.get("app");
    if (!origin || !app || app.isDestroyed()) return show("app", "app", route);
    void Promise.resolve(app.loadURL(`${origin}${route}`)).catch((err) =>
      d.log(`tray: window: ${err instanceof Error ? err.message : err}`),
    );
    app.show();
    app.focus();
    return app;
  };

  return {
    /** Open in app window (section 3): the dashboard, signed in as the tray. */
    app: () => show("app", "app", "/"),
    /** The approval window of one action (section 4). @param {string} id */
    approval: (id) =>
      show(
        `approval:${id}`,
        "approval",
        `/#/approvals/action:${encodeURIComponent(id)}?window=1`,
      ),
    /**
     * The proposal window of one proposal (section 5), or, while the app
     * window is open, the proposal in it.
     * @param {string} id
     */
    proposal: (id) => {
      const app = open.get("app");
      if (app && !app.isDestroyed() && d.tray.origin()) {
        open.get(`proposal:${id}`)?.close();
        return navigateApp(`/#/approvals/proposal:${encodeURIComponent(id)}`);
      }
      return show(
        `proposal:${id}`,
        "proposal",
        `/#/approvals/proposal:${encodeURIComponent(id)}?window=1`,
      );
    },
    closeAll() {
      for (const win of [...open.values()]) {
        if (!win.isDestroyed()) win.close();
      }
      open.clear();
    },
  };
}
