// The Electron notification host (ux/tray.md section 9, constraint 5). On
// macOS the buttons are `Notification` `actions`. On Windows the notification
// is a toast (`toastXml`) and every click arrives in
// `Notification.handleActivation`, where `arguments` tells a button from a
// click on the toast body (spikes/SP-6/FINDINGS.md).

/**
 * @typedef {object} Spec
 * @property {string} title
 * @property {string} [body]
 * @property {{ label: string, onClick: () => void }[]} [buttons]
 * @property {() => void} [onClick] The toast body was clicked.
 */

/** @param {string} text */
function escapeXml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * @param {{
 *   electron: any,
 *   platform: string,
 *   clock: { nowMs(): number },
 *   log: (line: string) => void,
 * }} d
 */
export function createNotifier(d) {
  const { Notification } = d.electron;
  /** Held until closed, so a notification is not collected while shown. */
  const live = new Set();
  /** Windows toasts by launch id; the id starts with the start time, so a toast left in the Action Center by an earlier run matches nothing. */
  /** @type {Map<string, Spec>} */
  const toasts = new Map();
  const prefix = `n${d.clock.nowMs().toString(36)}x`;
  let count = 0;

  /** @param {() => void} fn */
  const safe = (fn) => {
    try {
      fn();
    } catch (err) {
      d.log(`tray: notification: ${err instanceof Error ? err.message : err}`);
    }
  };

  if (d.platform === "win32") {
    Notification.handleActivation(
      (/** @type {{ arguments: string }} */ details) => {
        const [id, index] = String(details.arguments).split(":");
        const spec = toasts.get(id);
        if (!spec) return;
        if (index === undefined) safe(() => spec.onClick?.());
        else safe(() => spec.buttons?.[Number(index)]?.onClick());
      },
    );
  }

  /** @param {Spec} spec */
  const toastXml = (spec) => {
    const id = `${prefix}${++count}`;
    toasts.set(id, spec);
    const buttons = (spec.buttons ?? []).map(
      (b, i) =>
        `<action content="${escapeXml(b.label)}" arguments="${id}:${i}" activationType="foreground"/>`,
    );
    return [
      `<toast activationType="foreground" launch="${id}">`,
      '<visual><binding template="ToastGeneric">',
      `<text>${escapeXml(spec.title)}</text>`,
      spec.body ? `<text>${escapeXml(spec.body)}</text>` : "",
      "</binding></visual>",
      buttons.length > 0 ? `<actions>${buttons.join("")}</actions>` : "",
      "</toast>",
    ].join("");
  };

  return {
    /** @param {Spec} spec */
    show(spec) {
      const n =
        d.platform === "win32"
          ? new Notification({ toastXml: toastXml(spec) })
          : new Notification({
              title: spec.title,
              body: spec.body,
              ...(spec.buttons?.length
                ? {
                    actions: spec.buttons.map((b) => ({
                      type: "button",
                      text: b.label,
                    })),
                  }
                : {}),
            });
      if (d.platform !== "win32") {
        n.on("click", () => safe(() => spec.onClick?.()));
        n.on("action", (/** @type {unknown} */ _e, /** @type {number} */ i) =>
          safe(() => spec.buttons?.[i]?.onClick()),
        );
      }
      live.add(n);
      n.on("close", () => live.delete(n));
      n.on("failed", (/** @type {unknown} */ _e, /** @type {unknown} */ err) =>
        d.log(`tray: notification failed: ${err}`),
      );
      safe(() => n.show());
    },
  };
}
