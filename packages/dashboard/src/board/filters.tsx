// The board's filters: a button in the page header that opens them.

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./parts.tsx";
import type { BoardStore } from "./store.ts";

function Choice(props: {
  label: string;
  any: string;
  values: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  const { label, any, values, value, onChange } = props;
  const all = [...new Set(value ? [...values, value] : values)];
  return (
    <label>
      {label}
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">{any}</option>
        {all.map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
    </label>
  );
}

export function Filters({ store }: { store: BoardStore }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const { filters } = store;
  const on = Object.values(filters).filter(Boolean).length;

  useEffect(() => {
    if (!open) return;
    box.current?.querySelector("input")?.focus();
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [open]);

  const slot = document.getElementById("px-board-tools");
  if (!slot) return null;
  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape anywhere in it closes it
    <div
      ref={box}
      className="px-filter"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || !open) return;
        e.stopPropagation();
        setOpen(false);
        button.current?.focus();
      }}
    >
      <button
        ref={button}
        type="button"
        className="px-icon-button"
        aria-label={on > 0 ? `Filter cards, ${on} on` : "Filter cards"}
        aria-expanded={open}
        title="Filter cards"
        data-px-filter=""
        data-on={on > 0 ? "" : undefined}
        onClick={() => setOpen(!open)}
      >
        <Icon name="filter" />
      </button>
      {open && (
        <search className="px-filter-panel" aria-label="Filter cards">
          <label>
            Text
            <input
              type="search"
              value={filters.q}
              onChange={(e) => store.setFilters({ q: e.target.value })}
            />
          </label>
          <Choice
            label="Project"
            any="Any project"
            values={store.projects}
            value={filters.project}
            onChange={(project) => store.setFilters({ project })}
          />
          <Choice
            label="Label"
            any="Any label"
            values={store.labels}
            value={filters.label}
            onChange={(label) => store.setFilters({ label })}
          />
          <Choice
            label="Type"
            any="Any type"
            values={store.types}
            value={filters.type}
            onChange={(type) => store.setFilters({ type })}
          />
          <label className="px-filter-check">
            <input
              type="checkbox"
              checked={filters.needs}
              onChange={(e) => store.setFilters({ needs: e.target.checked })}
            />
            Needs you
          </label>
          <label className="px-filter-check">
            <input
              type="checkbox"
              checked={filters.pending}
              onChange={(e) => store.setFilters({ pending: e.target.checked })}
            />
            Waiting for an answer
          </label>
          <button
            type="button"
            disabled={on === 0}
            onClick={() =>
              store.setFilters({
                q: "",
                label: "",
                project: "",
                type: "",
                needs: false,
                pending: false,
              })
            }
          >
            Show everything
          </button>
        </search>
      )}
    </div>,
    slot,
  );
}
