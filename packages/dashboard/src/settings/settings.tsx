// Settings, `#/settings/<tab>`: the tabs by subject at the left (a select on
// phones) and the open one.

import type { ComponentType } from "react";
import { createRoot } from "react-dom/client";
import type { PATHS } from "../../../plexus/src/dashboard/shell/assets/icons.js";
import { Icon } from "../board/parts.tsx";
import type { ViewContext } from "../types.ts";
import { Appearance } from "./appearance.tsx";
import { Board } from "./board.tsx";
import { Credentials } from "./credentials.tsx";
import { Files } from "./files.tsx";
import { Host } from "./host.tsx";
import type { TabProps } from "./parts.tsx";
import { Plugins } from "./plugins.tsx";
import { Policy } from "./policy.tsx";
import { Proposals } from "./proposals.tsx";
import { Backup, Doctor, Storage } from "./upkeep.tsx";
import "./settings.css";

type Tab = {
  id: string;
  title: string;
  icon: keyof typeof PATHS;
  Body: ComponentType<TabProps>;
};

const GROUPS: { title: string; tabs: Tab[] }[] = [
  {
    title: "Agents",
    tabs: [
      { id: "policy", title: "Send policy", icon: "send", Body: Policy },
      { id: "host", title: "Agent host", icon: "session", Body: Host },
    ],
  },
  {
    title: "Connections",
    tabs: [
      {
        id: "plugins",
        title: "Plugins and packages",
        icon: "plug",
        Body: Plugins,
      },
      {
        id: "credentials",
        title: "Credentials",
        icon: "key",
        Body: Credentials,
      },
    ],
  },
  {
    title: "Dashboard",
    tabs: [
      {
        id: "appearance",
        title: "Appearance",
        icon: "palette",
        Body: Appearance,
      },
      { id: "board", title: "Board", icon: "columns", Body: Board },
    ],
  },
  {
    title: "Configuration",
    tabs: [
      { id: "files", title: "Config files", icon: "page", Body: Files },
      {
        id: "proposals",
        title: "Config proposals",
        icon: "edit",
        Body: Proposals,
      },
    ],
  },
  {
    title: "Upkeep",
    tabs: [
      { id: "storage", title: "Storage", icon: "disk", Body: Storage },
      { id: "backup", title: "Backup", icon: "save", Body: Backup },
      { id: "doctor", title: "Doctor", icon: "pulse", Body: Doctor },
    ],
  },
];

function Settings(props: TabProps & { current: string }) {
  const { current, ...rest } = props;
  const tab = GROUPS.flatMap((g) => g.tabs).find((t) => t.id === current);
  if (!tab) return null;
  return (
    <section className="pt" aria-label="Settings">
      <nav className="pt-nav" aria-label="Settings">
        {GROUPS.map((g) => (
          <div key={g.title}>
            <h2>{g.title}</h2>
            <ul>
              {g.tabs.map((t) => (
                <li key={t.id}>
                  <a
                    href={`#/settings/${t.id}`}
                    aria-current={t === tab ? "page" : undefined}
                  >
                    <Icon name={t.icon} size={18} />
                    {t.title}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="pt-main">
        <select
          className="pt-pick"
          aria-label="Settings tab"
          value={current}
          onChange={(e) => {
            location.hash = `#/settings/${e.target.value}`;
          }}
        >
          {GROUPS.map((g) => (
            <optgroup key={g.title} label={g.title}>
              {g.tabs.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <h1>{tab.title}</h1>
        <tab.Body {...rest} />
      </div>
    </section>
  );
}

/** Draws the tab `current` in `el` for the page shell. */
export function mount(
  el: HTMLElement,
  current: string,
  query: Record<string, string>,
  ctx: ViewContext,
) {
  const watching = new Set<{ fn: () => void; types?: RegExp }>();
  const watch: TabProps["watch"] = (fn, types) => {
    const entry = { fn, types };
    watching.add(entry);
    return () => watching.delete(entry);
  };
  const root = createRoot(el);
  root.render(
    <Settings current={current} query={query} ctx={ctx} watch={watch} />,
  );
  return {
    refetch() {
      for (const { fn } of watching) fn();
    },
    events(events: { type: string }[]) {
      for (const { fn, types } of watching) {
        if (types && events.some((e) => types.test(e.type))) fn();
      }
    },
    unmount: () => root.unmount(),
  };
}
