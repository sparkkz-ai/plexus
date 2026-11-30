// A tray window host backed by Playwright's Chromium, for the renderer
// scenarios. It plays Electron's part with the same calls: each window is a
// page in one browser context (the tray's session), every request goes
// through the session's `onBeforeSendHeaders` hook before it leaves and
// every response through `onHeadersReceived` before the page gets it, and a
// main-frame navigation other than `loadURL`'s goes through `will-navigate`.
// The headers are added outside the page, as Electron's main process does,
// so the page never sees them.

/**
 * @typedef {object} Seen What the page was given for one request.
 * @property {string} url
 * @property {Record<string, string>} pageHeaders The request headers the page set.
 * @property {number} status
 * @property {Record<string, string>} headers The response headers the page got.
 * @property {string} body The response body the page got ("" for a stream).
 *
 * @typedef {object} Sent What left for one request, without its credential.
 * @property {string} url
 * @property {string | undefined} client Its `X-Plexus-Client`.
 * @property {boolean} bearer Whether it carried `Authorization: Bearer`.
 */

/** @param {Record<string, any[]>} map @param {string} key @param {any} value */
function add(map, key, value) {
  if (!map[key]) map[key] = [];
  map[key].push(value);
}

/** @param {Function | null} listener @param {any} details */
function ask(listener, details) {
  return new Promise((resolve) => {
    if (!listener) resolve({});
    else listener(details, resolve);
  });
}

/**
 * @param {import("@playwright/test").Browser} browser
 * @param {{ time?: number }} [o] The page clock's start.
 */
export async function createBrowserHost(browser, o = {}) {
  const context = await browser.newContext({
    locale: "en-GB",
    timezoneId: "UTC",
  });
  if (o.time !== undefined) await context.clock.install({ time: o.time });
  /** @type {Function | null} */
  let before = null;
  /** @type {Function | null} */
  let received = null;
  /** @type {Function | null} */
  let permission = null;
  const session = {
    webRequest: {
      /** @param {Function} fn */
      onBeforeSendHeaders(fn) {
        before = fn;
      },
      /** @param {Function} fn */
      onHeadersReceived(fn) {
        received = fn;
      },
    },
    /** @param {Function} fn */
    setPermissionRequestHandler(fn) {
      permission = fn;
    },
    setPermissionCheckHandler() {},
  };
  /** @type {Seen[]} */
  const seen = [];
  /** @type {Sent[]} */
  const sent = [];
  /** @type {string[]} */
  const external = [];
  /** @type {Map<import("@playwright/test").Page, { allow: string | null, navigate: Function[] }>} */
  const pages = new Map();
  /** @type {Promise<unknown>[]} */
  const pending = [];

  let closed = false;
  context.on("close", () => {
    closed = true;
  });
  /** @type {string[]} */
  const errors = [];

  /** @param {import("@playwright/test").Route} route */
  const handle = async (route) => {
    const req = route.request();
    const url = req.url();
    if (!/^https?:/.test(url)) return route.continue();
    const page = req.frame().page();
    const w = pages.get(page);
    if (w && req.isNavigationRequest() && req.frame() === page.mainFrame()) {
      if (url === w.allow) {
        w.allow = null;
      } else {
        let prevented = false;
        const e = {
          url,
          preventDefault() {
            prevented = true;
          },
        };
        for (const fn of w.navigate) fn(e, url);
        if (prevented) return route.abort();
      }
    }
    const pageHeaders = req.headers();
    /** @type {any} */
    const out = await ask(before, {
      url,
      method: req.method(),
      resourceType: req.resourceType(),
      requestHeaders: { ...pageHeaders },
    });
    if (out.cancel) return route.abort();
    const headers = out.requestHeaders ?? pageHeaders;
    /** @param {string} name */
    const value = (name) =>
      Object.entries(headers).find(([k]) => k.toLowerCase() === name)?.[1];
    sent.push({
      url,
      client: value("x-plexus-client"),
      bearer: /^Bearer /.test(value("authorization") ?? ""),
    });
    if ((pageHeaders.accept ?? "").includes("text/event-stream")) {
      // A stream never ends, so it cannot be fetched and fulfilled; the
      // headers still go on it from outside the page.
      seen.push({ url, pageHeaders, status: 0, headers: {}, body: "" });
      return route.continue({ headers });
    }
    const response = await route.fetch({ headers, maxRedirects: 0 });
    /** @type {Record<string, string[]>} */
    const raw = {};
    for (const { name, value } of response.headersArray()) {
      add(raw, name, value);
    }
    /** @type {any} */
    const got = await ask(received, {
      url,
      method: req.method(),
      statusCode: response.status(),
      responseHeaders: raw,
    });
    /** @type {Record<string, string>} */
    const flat = {};
    for (const [name, values] of Object.entries(got.responseHeaders ?? raw)) {
      flat[name] = values.join(", ");
    }
    const body = await response.body();
    seen.push({
      url,
      pageHeaders,
      status: response.status(),
      headers: flat,
      body: body.toString("utf8"),
    });
    await route.fulfill({ status: response.status(), headers: flat, body });
  };

  // A request still in flight when the browser closes at the end of a test
  // fails; that is not the test's failure.
  await context.route(
    () => true,
    async (route) => {
      try {
        await handle(route);
      } catch (err) {
        if (closed) return;
        errors.push(String(err));
        await route.abort().catch(() => {});
      }
    },
  );

  /** @param {any} options */
  const createWindow = (options) => {
    /** @type {Record<string, Function[]>} */
    const winEvents = {};
    /** @type {Function[]} */
    const navigate = [];
    let destroyed = false;
    const ready = context.newPage().then((page) => {
      pages.set(page, { allow: null, navigate });
      return page;
    });
    const win = {
      options,
      page: ready,
      /** @param {string} url */
      async loadURL(url) {
        const page = await ready;
        const w = pages.get(page);
        if (w) w.allow = url;
        const done = page.goto(url);
        pending.push(done.catch(() => {}));
        await done;
      },
      focus() {},
      show() {},
      close() {
        if (destroyed) return;
        destroyed = true;
        pending.push(ready.then((p) => p.close()));
        for (const fn of winEvents.closed ?? []) fn();
      },
      isDestroyed: () => destroyed,
      /** @param {string} event @param {Function} fn */
      on(event, fn) {
        add(winEvents, event, fn);
        return win;
      },
      webContents: {
        session,
        setWindowOpenHandler() {},
        /** @param {string} event @param {Function} fn */
        on(event, fn) {
          if (event === "will-navigate") navigate.push(fn);
          return win.webContents;
        },
      },
    };
    return win;
  };

  return {
    context,
    errors,
    seen,
    sent,
    external,
    permission: () => permission,
    createWindow,
    /** @param {string} url */
    async openExternal(url) {
      external.push(url);
    },
    async close() {
      closed = true;
      await Promise.all(pending);
      await context.close();
    },
  };
}
