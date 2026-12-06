// The Electron entry's wiring (ux/tray.md section 9): the tested modules
// (main, menu, notifications, windows) connected to Electron's `Tray`, `Menu`,
// `BrowserWindow`, `Notification`, `dialog`, `clipboard` and `shell`. Electron
// is passed in, so tests run this against a fake. The app has no window at
// start; it lives in the tray.

import { appendFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { appUserModelId } from "./app-id.cjs";
import { createIconImage, iconKey, iconState } from "./icon.js";
import { createTrayMain } from "./main/index.js";
import { createMenu } from "./main/menu.js";
import { createNotifications } from "./main/notifications.js";
import { createNotifier } from "./notifier.js";
import { createWindows, fromElectron } from "./windows/index.js";

/** Exit code of a quit that did not come from the menu; launchd restarts on it. */
export const RESTART_EXIT_CODE = 75;

/** The buttons of the tray's own notices, as the menu items they run. */
const NOTICE_BUTTONS = { Start: "start", "Open log": "log" };

/**
 * Where Electron keeps its caches, locks and local state: the OS cache folder,
 * so nothing of it lands in the config folder (a git repository).
 * @param {string} platform
 * @param {Record<string, string | undefined>} env
 * @param {string} homedir
 */
export function userDataDir(platform, env, homedir) {
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  let base;
  if (platform === "darwin") base = join(homedir, "Library", "Caches");
  else if (platform === "win32") {
    base = env.LOCALAPPDATA ?? join(homedir, "AppData", "Local");
  } else base = env.XDG_CACHE_HOME ?? join(homedir, ".cache");
  return join(base, "plexus", "tray");
}

/** @param {string} line */
const stderr = (line) => process.stderr.write(`${line}\n`);

/**
 * @param {import("./main/menu.js").MenuItem[]} items
 * @param {(id: string) => void} run
 * @returns {any[]}
 */
export function toNative(items, run) {
  return items.map((i) => {
    if (i.type === "separator") return { type: "separator" };
    return {
      id: i.id,
      label: i.label,
      accessibilityLabel: i.accessibleLabel,
      enabled: i.enabled,
      accelerator: i.accelerator,
      ...(i.submenu
        ? { submenu: toNative(i.submenu, run) }
        : { click: () => run(/** @type {string} */ (i.id)) }),
    };
  });
}

/**
 * @param {{
 *   electron: any,
 *   platform?: string,
 *   packageName?: string,
 *   createTrayMain?: typeof createTrayMain,
 *   clock?: { nowMs(): number },
 *   timers?: import("./main/tray.js").Timers,
 *   log?: (line: string) => void,
 *   proc?: NodeJS.EventEmitter & { pid?: number },
 *   appendExitLog?: (file: string, line: string) => void,
 * }} o
 */
export async function run(o) {
  const { app, Tray, Menu, nativeImage, dialog, clipboard, shell } = o.electron;
  const theme = o.electron.nativeTheme;
  const platform = o.platform ?? process.platform;
  const log = o.log ?? stderr;
  const clock = o.clock ?? { nowMs: () => Date.now() };
  const timers = o.timers ?? {
    setTimeout: (/** @type {() => void} */ fn, /** @type {number} */ ms) =>
      setTimeout(fn, ms).unref(),
    clearTimeout: (/** @type {any} */ h) => clearTimeout(h),
  };
  const packageName =
    o.packageName ?? createRequire(import.meta.url)("../package.json").name;

  const userData = userDataDir(platform, process.env, os.homedir());
  app.setPath("userData", userData);
  // Why the tray quit, in `exit.log` beside Electron's own files. The tray has
  // been seen to vanish with no crash report.
  const proc = o.proc ?? process;
  const append =
    o.appendExitLog ??
    ((/** @type {string} */ file, /** @type {string} */ line) =>
      appendFileSync(file, line));
  const exitFile = path.join(userData, "exit.log");
  /** @param {string} what */
  const exitLog = (what) => {
    try {
      append(
        exitFile,
        `${new Date(clock.nowMs()).toISOString()} pid ${process.pid} ppid ${process.ppid} ${what}\n`,
      );
    } catch {
      // Logging must never stop the tray.
    }
  };
  exitLog("started");
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    proc.on(sig, (/** @type {string} */ name) => exitLog(`signal ${name}`));
  }
  proc.on("exit", (/** @type {number} */ code) =>
    exitLog(`process exit ${code}`),
  );
  // The tray exits 0 only for its own menu Quit or a system shutdown. Any other
  // quit request (seen with no signal and no menu click) exits non-zero, so the
  // launchd agent (KeepAlive SuccessfulExit false) restarts it.
  let quitAllowed = false;
  o.electron.powerMonitor?.on("shutdown", () => {
    quitAllowed = true;
    exitLog("system shutdown");
  });
  app.on("quit", (/** @type {unknown} */ _e, /** @type {number} */ code) =>
    exitLog(`quit with exit code ${code}`),
  );
  app.setAppUserModelId(appUserModelId(packageName));
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return null;
  }
  app.dock?.hide();
  // Closing the last window must not quit the tray app.
  app.on("window-all-closed", () => {});
  await app.whenReady();

  const notifier = createNotifier({
    electron: o.electron,
    platform,
    clock,
    log,
  });
  /** @type {ReturnType<typeof createMenu>} */
  let menu;
  /** @type {ReturnType<typeof createNotifications>} */
  let notifications;
  /** @type {{ snapshot(): any } | undefined} */
  let trayModel;
  let iconShown = "";
  // The macOS menu bar is drawn dark whatever the app theme says (it follows
  // the wallpaper), so macOS always gets the light-on-dark icon.
  const iconDark = () =>
    platform === "darwin" ? true : (theme?.shouldUseDarkColors ?? true);
  /** The icon for the current state and theme; set only when it changed. */
  const paintIcon = () => {
    const snap = trayModel?.snapshot();
    const s = iconState(snap?.state ?? "Starting", snap?.needsYou?.length ?? 0);
    const dark = iconDark();
    const key = iconKey(s, dark, platform === "darwin" ? "wide" : "square");
    if (key === iconShown) return;
    iconShown = key;
    icon.setImage(createIconImage(nativeImage, s, { dark, platform }));
  };
  const icon = new Tray(
    createIconImage(nativeImage, iconState("Starting", 0), {
      dark: iconDark(),
      platform,
    }),
  );
  iconShown = iconKey(
    iconState("Starting", 0),
    iconDark(),
    platform === "darwin" ? "wide" : "square",
  );
  theme?.on("updated", paintIcon);

  const render = () => {
    if (!menu) return;
    paintIcon();
    icon.setToolTip(menu.iconLabel());
    icon.setContextMenu(
      Menu.buildFromTemplate(
        toNative(menu.template(), (id) => void menu.run(id)),
      ),
    );
  };
  const main = await (o.createTrayMain ?? createTrayMain)({
    shell: {
      render,
      notify: (notice) =>
        notifier.show({
          title: notice.text,
          buttons: notice.buttons.map((label) => ({
            label,
            onClick: () => {
              const id = /** @type {Record<string, string>} */ (NOTICE_BUTTONS)[
                label
              ];
              if (id) void menu.run(id);
            },
          })),
        }),
    },
    log,
  });
  const { tray } = main;
  trayModel = tray;
  const windows = createWindows({
    tray,
    host: fromElectron(o.electron),
    log,
    onAction: (a) => notifications.windowAction(a),
  });
  menu = createMenu({
    tray,
    data: main.data,
    open: (url) => shell.openExternal(url),
    copy: (text) => clipboard.writeText(text),
    confirm: async (text) =>
      (
        await dialog.showMessageBox({
          type: "question",
          message: text,
          buttons: ["Stop", "Cancel"],
          defaultId: 1,
          cancelId: 1,
        })
      ).response === 0,
    openPath: async (file) => {
      const err = await shell.openPath(file);
      if (err) log(`tray: open ${file}: ${err}`);
    },
    quit: () => {
      exitLog("menu: Quit tray app");
      quitAllowed = true;
      app.quit();
    },
    notify: (notice) => notifier.show({ title: notice.text }),
    log,
    windows,
  });
  notifications = createNotifications({
    tray,
    host: {
      notify: (toast) =>
        notifier.show({
          title: toast.title,
          body: toast.body,
          buttons: toast.button
            ? [{ label: toast.button, onClick: () => toast.onClick?.() }]
            : [],
          onClick: toast.onClick,
        }),
    },
    open: { item: menu.openItem, needsYou: () => icon.popUpContextMenu() },
    clock,
    timers,
    log,
  });

  // With a context menu set, a left click on Windows opens the dashboard and a
  // right click opens the menu; macOS opens the menu on either.
  if (platform === "win32") icon.on("click", () => void menu.run("dashboard"));
  app.on("second-instance", () => void menu.run("dashboard"));
  app.on("before-quit", () => {
    windows.closeAll();
    notifications.close();
    tray.close();
    icon.destroy();
    if (quitAllowed) {
      exitLog("before-quit");
      return;
    }
    // macOS has already begun terminating the process, so refusing is not
    // possible. Exit non-zero so the launchd agent starts the tray again.
    exitLog(
      `before-quit not from the menu: exiting ${RESTART_EXIT_CODE} (up ${Math.round(process.uptime())}s)`,
    );
    app.exit(RESTART_EXIT_CODE);
  });

  render();
  tray.watch();
  return { tray, menu, windows, notifications };
}
