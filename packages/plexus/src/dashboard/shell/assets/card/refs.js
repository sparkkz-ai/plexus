// What a card stands for, in a word: the pill under it and at the top of its
// popup. A ref of the outside world has its own mark and a link.

import { h } from "../dom.js";
import { icon } from "../icons.js";
import { linkRef, refUrl } from "./links.js";

/** @typedef {{ system: string, kind: string, id: string, role?: string }} Ref */
/** @typedef {keyof typeof import("../icons.js").PATHS} IconName */

/** @type {Record<string, { icon: IconName, label: string }>} */
const KINDS = {
  message: { icon: "message", label: "message" },
  page: { icon: "page", label: "page" },
};

/** @param {string} word */
const capital = (word) => word.charAt(0).toUpperCase() + word.slice(1);

/**
 * How a ref is named: a tracker's own key, a GitHub issue as `repo#12`, a
 * pull request as `PR repo#12`. The owner is left to the tooltip.
 * @param {Ref} ref
 * @returns {{ icon: IconName, text: string, title: string }}
 */
export function refName(ref) {
  const id = String(ref.id);
  const system = ref.system === "github" ? "GitHub" : capital(ref.system);
  const kind = ref.kind === "pr" ? "pull request" : ref.kind;
  const title = `${system} ${kind}: ${id}`;
  if (ref.system === "github") {
    const short = id.slice(id.indexOf("/") + 1);
    if (ref.kind === "pr") return { icon: "pr", text: `PR ${short}`, title };
    return {
      icon: ref.kind === "issue" ? "issue" : "link",
      text: short,
      title,
    };
  }
  if (ref.kind === "issue") return { icon: "ticket", text: id, title };
  // Ids such as a Slack message's say nothing to a reader.
  const known = KINDS[ref.system === "slack" ? "message" : ref.kind];
  if (known) {
    return {
      icon: known.icon,
      text: `${capital(ref.system)} ${known.label}`,
      title,
    };
  }
  return { icon: "link", text: id, title };
}

/** @type {Record<string, { icon: IconName, text: string }>} */
const PLAIN = {
  action: { icon: "send", text: "Approval" },
  inbox: { icon: "message", text: "Inbox" },
  reminder: { icon: "waiting", text: "Reminder" },
};

/**
 * What a card stands for: its main ref, else what kind of card it is.
 * `more` are its other refs.
 * @param {any} card A card model or a job.
 * @returns {{ icon: IconName, text: string, title: string, url: string | null, ref: Ref | null, more: Ref[] }}
 */
export function cardRef(card) {
  const refs = /** @type {Ref[]} */ (card.refs ?? []).filter(
    (r) => r?.system && r.kind && r.id,
  );
  const id = String(card.id ?? "");
  const own = id.startsWith("inbox:");
  const ref = own ? (refs[0] ?? null) : linkRef(card);
  if (ref) {
    const url = own ? refUrl(card.url) : refUrl(ref);
    return { ...refName(ref), url, ref, more: refs.filter((r) => r !== ref) };
  }
  const plain = PLAIN[id.slice(0, id.indexOf(":"))];
  const type = String(card.kind ?? "").replace(/^job:/, "") || card.type;
  /** @type {{ icon: IconName, text: string }} */
  const named = plain ?? {
    icon: type === "project" ? "project" : "task",
    text: capital(String(type || "task")),
  };
  return {
    ...named,
    title: named.text,
    url: own ? refUrl(card.url) : null,
    ref: null,
    more: refs,
  };
}

/** The tooltip of `+n`. @param {Ref[]} more */
export const moreTitle = (more) => more.map((r) => refName(r).title).join("\n");

/**
 * The pill, for screens outside React.
 * @param {any} card
 * @returns {HTMLElement[]}
 */
export function refPill(card) {
  const { icon: mark, text, title, url, ref, more } = cardRef(card);
  const inside = [icon(mark, 16), h("span", {}, text)];
  return [
    url
      ? h(
          "a",
          {
            class: "px-ref",
            href: url,
            title,
            target: "_blank",
            rel: "noopener noreferrer",
          },
          ...inside,
        )
      : h(
          "span",
          { class: "px-ref", title, "data-plain": ref ? null : "" },
          ...inside,
        ),
    ...(more.length > 0
      ? [
          h(
            "span",
            { class: "px-muted", title: moreTitle(more) },
            `+${more.length}`,
          ),
        ]
      : []),
  ];
}
