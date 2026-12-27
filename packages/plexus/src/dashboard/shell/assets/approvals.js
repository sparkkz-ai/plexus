// The approval screen's route, `#/approvals[/<kind>:<id>]`. The screen is
// built from packages/dashboard into app/ and loaded on first use.

import { h } from "./dom.js";
import { enterWindow, isWindow } from "./window-mode.js";

// By address, as the built file is not part of the type-checked source.
const SCREEN = "/assets/app/approvals.js";

function addStyles() {
  if (document.querySelector('link[href="/assets/app/approvals.css"]')) return;
  document.head.append(
    h("link", { rel: "stylesheet", href: "/assets/app/approvals.css" }),
  );
}

/** @type {import("./views.js").View} */
export const approvalsView = {
  title: "Approvals",
  mount(el, route, ctx) {
    addStyles();
    const window = isWindow(route);
    const leaveWindow = window ? enterWindow() : null;
    const box = h("div");
    el.append(box);
    // The screen fills the window under the header, which grows and shrinks
    // with its banners: the buttons at the bottom must stay in view.
    const fit = () => {
      const top = Math.ceil(
        el.getBoundingClientRect().top + globalThis.scrollY,
      );
      box.style.setProperty("--pa-top", `${top}px`);
    };
    const observer = new ResizeObserver(fit);
    observer.observe(document.body);
    fit();
    /** @type {{ refetch: () => void, unmount: () => void } | null} */
    let screen = null;
    let gone = false;
    void import(SCREEN).then((m) => {
      if (!gone) screen = m.mount(box, route.param, ctx, { window });
    });
    return {
      refetch: () => screen?.refetch(),
      events(events) {
        if (
          events.some(
            (e) => e.type === "action.state" || e.type === "proposal.state",
          )
        ) {
          screen?.refetch();
        }
      },
      unmount() {
        gone = true;
        observer.disconnect();
        leaveWindow?.();
        screen?.unmount();
      },
    };
  },
};
