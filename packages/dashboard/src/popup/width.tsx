// The popup's width: a handle on its right edge drags it, and Full screen
// fills the window. Both are remembered.

import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../board/parts.tsx";
import { store, stored } from "./parts.tsx";

const WIDTH_KEY = "px.card.width";
const MIN_WIDTH = 480;
const WIDTH_STEP = 40;

type Size = { width?: number; full?: boolean };

export function WidthControl({ frame }: { frame: HTMLElement }) {
  const handle = useRef<HTMLHRElement>(null);
  const [size, setSize] = useState<Size>(() => stored(WIDTH_KEY));
  const full = size.full === true;
  const { width } = size;
  const current = () => frame.getBoundingClientRect().width;
  const change = (next: Size) => {
    store(WIDTH_KEY, next);
    setSize(next);
  };
  const setWidth = (to: number) =>
    change({
      ...size,
      width: Math.max(
        MIN_WIDTH,
        Math.min(document.documentElement.clientWidth, to),
      ),
    });

  useLayoutEffect(() => {
    frame.toggleAttribute("data-full", full);
    if (typeof width === "number" && width >= MIN_WIDTH) {
      frame.style.setProperty("--px-card-width", `${Math.round(width)}px`);
    } else {
      frame.style.removeProperty("--px-card-width");
    }
    const now = Math.round(frame.getBoundingClientRect().width);
    handle.current?.setAttribute("aria-valuenow", String(now));
  }, [frame, full, width]);

  /** The popup stays centred, so each side moves by the same amount. */
  const drag = (e: PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const centre = document.documentElement.clientWidth / 2;
    const to = Math.round(2 * Math.abs(e.clientX - centre));
    frame.style.setProperty("--px-card-width", `${Math.max(MIN_WIDTH, to)}px`);
  };

  const label = full ? "Exit full screen" : "Full screen";
  return (
    <>
      <button
        type="button"
        className="px-popup-full px-icon-button"
        data-testid="popup-full"
        aria-pressed={full}
        aria-label={label}
        title={label}
        onClick={() => change({ ...size, full: !full })}
      >
        <Icon name={full ? "shrink" : "full"} size={20} />
      </button>
      <hr
        ref={handle}
        className="px-popup-handle"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label="Popup width"
        aria-valuemin={MIN_WIDTH}
        aria-valuenow={MIN_WIDTH}
        title="Drag to change the width"
        data-testid="popup-width"
        hidden={full}
        onKeyDown={(e) => {
          if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
          e.preventDefault();
          setWidth(current() + (e.key === "ArrowRight" ? 2 : -2) * WIDTH_STEP);
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={drag}
        onLostPointerCapture={() => setWidth(current())}
      />
    </>
  );
}
