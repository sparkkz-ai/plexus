// A fake of the Electron calls the tray entry makes, with Electron's call
// shapes: `app`, `Tray`, `Menu`, `Notification`, `BrowserWindow`, `dialog`,
// `clipboard`, `shell` and `nativeImage`. Everything is recorded in `calls`.

/**
 * @param {{ lock?: boolean, mac?: boolean, dark?: boolean }} [o]
 */
export function createFakeElectron(o = {}) {
  /** @type {Record<string, any[]>} */
  const handlers = {};
  /** @type {any[]} */
  const calls = [];
  /** @type {any[]} */
  const trays = [];
  /** @type {any[]} */
  const notifications = [];
  /** @type {any[]} */
  const windows = [];
  /** @type {{ activation: ((d: any) => void) | null }} */
  const win = { activation: null };

  const app = {
    /** @param {string} id */
    setAppUserModelId: (id) => calls.push(["setAppUserModelId", id]),
    /** @param {string} name @param {string} dir */
    setPath: (name, dir) => calls.push(["setPath", name, dir]),
    requestSingleInstanceLock: () => o.lock !== false,
    quit: () => calls.push(["quit"]),
    exit: (/** @type {number} */ code) => calls.push(["exit", code]),
    whenReady: () => Promise.resolve(),
    /** @param {string} name @param {Function} fn */
    on(name, fn) {
      handlers[name] ??= [];
      handlers[name].push(fn);
    },
    dock: o.mac ? { hide: () => calls.push(["dock.hide"]) } : undefined,
  };

  class Tray {
    /** @param {any} image */
    constructor(image) {
      this.image = image;
      this.tooltip = "";
      this.menu = /** @type {any} */ (null);
      /** @type {Record<string, Function>} */
      this.events = {};
      this.destroyed = false;
      trays.push(this);
    }
    /** @param {any} image */
    setImage(image) {
      this.image = image;
    }
    /** @param {string} t */
    setToolTip(t) {
      this.tooltip = t;
    }
    /** @param {any} m */
    setContextMenu(m) {
      this.menu = m;
    }
    /** @param {string} name @param {Function} fn */
    on(name, fn) {
      this.events[name] = fn;
    }
    popUpContextMenu() {}
    destroy() {
      this.destroyed = true;
    }
  }

  class Notification {
    /** @param {any} options */
    constructor(options) {
      this.options = options;
      /** @type {Record<string, Function>} */
      this.events = {};
      this.shown = false;
      notifications.push(this);
    }
    /** @param {string} name @param {Function} fn */
    on(name, fn) {
      this.events[name] = fn;
    }
    show() {
      this.shown = true;
    }
    static isSupported() {
      return true;
    }
    /** @param {(d: any) => void} fn */
    static handleActivation(fn) {
      win.activation = fn;
    }
  }

  class BrowserWindow {
    /** @param {any} options */
    constructor(options) {
      this.options = options;
      this.urls = /** @type {string[]} */ ([]);
      this.closed = false;
      /** @type {Record<string, Function>} */
      this.events = {};
      this.webContents = {
        id: windows.length + 1,
        session: {
          webRequest: {
            onBeforeSendHeaders() {},
            onHeadersReceived() {},
          },
          setPermissionRequestHandler() {},
          setPermissionCheckHandler() {},
        },
        on() {},
        setWindowOpenHandler() {},
      };
      windows.push(this);
    }
    /** @param {string} url */
    loadURL(url) {
      this.urls.push(url);
      return Promise.resolve();
    }
    focus() {}
    show() {}
    isDestroyed() {
      return this.closed;
    }
    close() {
      this.closed = true;
    }
    /** @param {string} name @param {Function} fn */
    on(name, fn) {
      this.events[name] = fn;
    }
  }

  /** @type {Record<string, Function[]>} */
  const power = {};
  const electron = {
    powerMonitor: {
      /** @param {string} name @param {Function} fn */
      on: (name, fn) => {
        power[name] = [...(power[name] ?? []), fn];
      },
    },
    app,
    Tray,
    Notification,
    BrowserWindow,
    Menu: {
      /** @param {any[]} template */
      buildFromTemplate: (template) => ({ template }),
    },
    nativeImage: {
      /** @param {string} url */
      createFromDataURL: (url) => ({ url }),
      createEmpty: () => ({
        reps: /** @type {any[]} */ ([]),
        /** @param {any} r */
        addRepresentation(r) {
          this.reps.push(r);
        },
      }),
    },
    nativeTheme: {
      shouldUseDarkColors: o.dark ?? false,
      /** @param {string} name @param {Function} fn */
      on(name, fn) {
        handlers[`theme:${name}`] ??= [];
        handlers[`theme:${name}`].push(fn);
      },
    },
    dialog: {
      /** @param {any} opts */
      showMessageBox: async (opts) => {
        calls.push(["showMessageBox", opts]);
        return { response: 0 };
      },
    },
    clipboard: {
      /** @param {string} text */
      writeText: (text) => calls.push(["writeText", text]),
    },
    shell: {
      /** @param {string} url */
      openExternal: async (url) => {
        calls.push(["openExternal", url]);
      },
      /** @param {string} file */
      openPath: async (file) => {
        calls.push(["openPath", file]);
        return "";
      },
    },
  };

  return {
    electron,
    calls,
    trays,
    notifications,
    windows,
    win,
    /** @param {string} name @param {...any} args */
    emit(name, ...args) {
      for (const fn of handlers[name] ?? []) fn(...args);
    },
    emitPower: (/** @type {string} */ name) => {
      for (const fn of power[name] ?? []) fn();
    },
    /** @param {string} name */
    listeners: (name) => handlers[name] ?? [],
  };
}
