// The card menu: where the job can go, a row of the board at a time, and what
// can be done with it.

import { boardMenu } from "../../../plexus/src/dashboard/shell/assets/board/drops.js";
import { focusMenuItems } from "../../../plexus/src/dashboard/shell/assets/board/focus.js";
import { labelEditor } from "../../../plexus/src/dashboard/shell/assets/board/labels.js";
import {
  closeMenu,
  type MenuItem,
  showMenu,
} from "../../../plexus/src/dashboard/shell/assets/board/menu.js";
import { openQuestion } from "../../../plexus/src/dashboard/shell/assets/board/question.js";
import { openStartRun } from "../../../plexus/src/dashboard/shell/assets/board/start-run.js";
import { actionButtons } from "../../../plexus/src/dashboard/shell/assets/contributions.js";
import { openDialog } from "../../../plexus/src/dashboard/shell/assets/dialog.js";
import { h } from "../../../plexus/src/dashboard/shell/assets/dom.js";
import { showToast } from "../../../plexus/src/dashboard/shell/assets/toasts.js";
import { type BoardStore, type Card, slug } from "./store.ts";

/** The label editor of a job, in a dialog. */
async function openLabels(store: BoardStore, id: string) {
  const { ctx } = store;
  const content = h("div", {});
  const dialog = openDialog({
    title: `Labels of ${id}`,
    content: [content],
    className: "px-labels-dialog",
  });
  const draw = async () => {
    const job = (await ctx.api.read("job.show", { id })).result;
    content.replaceChildren(
      labelEditor(job, ctx, () => {
        void draw().catch(() => {});
        void ctx.board().catch(() => {});
      }),
    );
  };
  try {
    await draw();
  } catch {
    dialog.close();
    showToast(`Could not read ${id}`, { error: true });
  }
}

export function openCardMenu(
  store: BoardStore,
  card: Card,
  at: { x: number; y: number },
) {
  const { ctx } = store;
  const id = slug(card.id);
  const { columns, work } = store.places;
  const { rows, order } = boardMenu(columns, work, card.id);
  const place = (item: (typeof rows)[number]["items"][number]): MenuItem => {
    const { label, target } = item;
    if (!target) return { label, note: "here" };
    return { label, run: () => void store.move(card.id, target) };
  };
  const groups: MenuItem[][] = [
    rows.map((row) => ({ label: row.title, submenu: row.items.map(place) })),
    order.length > 0
      ? [{ label: "Order in this list", submenu: order.map(place) }]
      : [],
    [
      {
        label: "Ask a question…",
        run: () => openQuestion(ctx, id, card.title),
      },
      ...focusMenuItems(ctx, store.host, store.sessionsOf(id), id),
      {
        label: "Start interactive run…",
        run: () => openStartRun(ctx, id, "interactive"),
      },
      {
        label: "Start yolo session…",
        run: () => openStartRun(ctx, id, "yolo"),
      },
    ],
    [
      { label: "Labels…", run: () => void openLabels(store, id) },
      {
        label: "Chat about this",
        write: false,
        run: () => ctx.chatAbout(`About ${card.id} (${card.title}): `),
      },
    ],
    actionButtons(card, { role: "menuitem", after: () => closeMenu() }).map(
      (node) => ({ node }),
    ),
  ];
  showMenu({
    ...at,
    label: `Actions for ${id}`,
    returnFocus: () =>
      document.querySelector<HTMLElement>(
        `[data-card="${CSS.escape(card.id)}"] .px-tile-menu`,
      ),
    items: groups
      .filter((g) => g.length > 0)
      .flatMap((g, i): MenuItem[] => (i === 0 ? g : ["-", ...g])),
  });
}
