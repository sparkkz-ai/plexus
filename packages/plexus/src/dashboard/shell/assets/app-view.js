// Loads a screen built from packages/dashboard into app/, and stands in for
// it until it is there.

import { h } from "./dom.js";

/** @typedef {import("./views.js").Mounted} Mounted */

/**
 * @param {HTMLElement} el Where the screen is drawn.
 * @param {string} name Its files' name in app/.
 * @param {(screen: any) => Mounted} mount Mounts it from its module.
 * @returns {Mounted & { unmount: () => void }}
 */
export function appView(el, name, mount) {
  // By address, as the built file is not part of the type-checked source.
  const file = `/assets/app/${name}`;
  if (!document.querySelector(`link[href="${file}.css"]`)) {
    document.head.append(h("link", { rel: "stylesheet", href: `${file}.css` }));
  }
  /** @type {Mounted | null} */
  let screen = null;
  let gone = false;
  import(`${file}.js`).then(
    (module) => {
      if (!gone) screen = mount(module);
    },
    () => {
      if (gone) return;
      el.append(
        h("p", { role: "alert" }, "This screen could not be loaded."),
        h(
          "button",
          { type: "button", onclick: () => location.reload() },
          "Reload",
        ),
      );
    },
  );
  return {
    refetch: () => screen?.refetch(),
    events: (events) => screen?.events?.(events),
    unsaved: () => screen?.unsaved?.() ?? false,
    unmount: () => {
      gone = true;
      screen?.unmount?.();
    },
  };
}
