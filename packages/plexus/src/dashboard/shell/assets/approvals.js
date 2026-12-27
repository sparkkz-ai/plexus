// The approval screen's route, `#/approvals[/<kind>:<id>]`. The screen is
// built from packages/dashboard into app/ and loaded on first use.

import { appView } from "./app-view.js";
import { h } from "./dom.js";
import { enterWindow, isWindow } from "./window-mode.js";

/** @type {import("./views.js").View} */
export const approvalsView = {
  title: "Approvals",
  mount(el, route, ctx) {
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
    const screen = appView(el, "approvals", (m) =>
      m.mount(box, route.param, ctx, { window }),
    );
    return {
      refetch: () => screen.refetch(),
      events(events) {
        if (
          events.some(
            (e) => e.type === "action.state" || e.type === "proposal.state",
          )
        ) {
          screen.refetch();
        }
      },
      unmount() {
        observer.disconnect();
        leaveWindow?.();
        screen.unmount();
      },
    };
  },
};
