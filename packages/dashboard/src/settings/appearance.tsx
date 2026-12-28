// Light, dark or as the system for this browser, and which themes those two
// are, for every browser.

import { useEffect, useState } from "react";
import {
  MODES,
  reloadColours,
  setTheme,
  storedTheme,
  THEME_EVENT,
} from "../../../plexus/src/dashboard/shell/assets/theme.js";
import { Loaded } from "../loader.tsx";
import { Panel, type TabProps, useTabLoader } from "./parts.tsx";

type Theme = { id: string; name: string; dark: boolean };
type Themes = {
  themes: Theme[];
  light: string;
  dark: string;
  problems: string[];
};

function Choices(props: {
  title: string;
  name: string;
  choices: { value: string; label: string; swatch?: boolean }[];
  value: string;
  pick: (value: string) => unknown;
}) {
  /** What was just chosen, until it is saved. */
  const [picked, setPicked] = useState<string | null>(null);
  const choose = async (value: string) => {
    setPicked(value);
    await props.pick(value);
    setPicked(null);
  };
  return (
    <fieldset className="pt-choices">
      <legend>{props.title}</legend>
      {props.choices.map(({ value, label, swatch }) => (
        <label key={value}>
          <input
            type="radio"
            name={props.name}
            value={value}
            checked={value === (picked ?? props.value)}
            onChange={() => void choose(value)}
          />
          {swatch && (
            <span
              className="px-swatch"
              data-swatch={value}
              aria-hidden="true"
            />
          )}
          {label}
        </label>
      ))}
    </fieldset>
  );
}

export function Appearance(props: TabProps) {
  const { ctx } = props;
  const [mode, setMode] = useState(storedTheme);
  useEffect(() => {
    const read = () => setMode(storedTheme());
    window.addEventListener(THEME_EVENT, read);
    return () => window.removeEventListener(THEME_EVENT, read);
  }, []);
  const loader = useTabLoader<Themes>(
    props,
    () => ctx.api.read("theme.list"),
    /^config\.changed$/,
  );
  const choose = async (kind: "light" | "dark", id: string) => {
    await ctx.run("config.set", { key: `themes.${kind}`, value: id });
    reloadColours();
    await loader.refetch();
  };
  const of = (themes: Theme[], dark: boolean) =>
    themes
      .filter((t) => t.dark === dark)
      .map((t) => ({ value: t.id, label: t.name, swatch: true }));
  return (
    <>
      <Panel>
        <Choices
          title="Show"
          name="px-mode"
          choices={[...MODES].map(([value, label]) => ({ value, label }))}
          value={mode}
          pick={setTheme}
        />
        <p className="px-muted">
          Saved in this browser only. The switch at the top of the page is the
          same setting.
        </p>
      </Panel>
      <Loaded loader={loader}>
        {({ themes, light, dark, problems }) => (
          <Panel>
            <Choices
              title="Light theme"
              name="px-light"
              choices={of(themes, false)}
              value={light}
              pick={(id) => choose("light", id)}
            />
            <Choices
              title="Dark theme"
              name="px-dark"
              choices={of(themes, true)}
              value={dark}
              pick={(id) => choose("dark", id)}
            />
            {problems.length > 0 && (
              <div className="pt-warning" role="status">
                <h3>To check in custom/themes.yaml</h3>
                <ul>
                  {problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              </div>
            )}
            <p>
              <a
                className="px-button"
                href="#/settings/files?path=custom/themes.yaml"
              >
                Edit your own themes
              </a>
            </p>
          </Panel>
        )}
      </Loaded>
    </>
  );
}
