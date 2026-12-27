import { type MouseEvent, useLayoutEffect, useRef } from "react";
import { PATHS } from "../../../plexus/src/dashboard/shell/assets/icons.js";

type Name = keyof typeof PATHS;

export const Icon = ({ name, size = 22 }: { name: Name; size?: number }) => (
  <svg
    className="px-icon"
    viewBox="0 0 24 24"
    width={size}
    height={size}
    strokeWidth={name === "more" ? 4.5 : undefined}
    aria-hidden="true"
  >
    <path d={PATHS[name]} />
  </svg>
);

/** A button that is only an icon; `write` turns it off while offline. */
export const IconButton = (props: {
  icon: Name;
  label: string;
  title?: string;
  className?: string;
  write?: boolean;
  menu?: boolean;
  busy?: boolean;
  testId?: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
}) => (
  <button
    type="button"
    className={`px-icon-button ${props.className ?? ""}`}
    aria-label={props.label}
    aria-haspopup={props.menu ? "menu" : undefined}
    aria-busy={props.busy || undefined}
    disabled={props.busy}
    title={props.title ?? props.label}
    data-px-write={props.write ? "" : undefined}
    data-testid={props.testId}
    onClick={props.onClick}
  >
    <Icon name={props.icon} />
  </button>
);

/** Page elements made outside React, made again when `of` changes. */
export function Slot(props: {
  make: () => Node | Node[];
  of: unknown;
  className?: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const { make, of, className } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `of` says when `make` gives something new
  useLayoutEffect(() => {
    const made = make();
    box.current?.replaceChildren(...(Array.isArray(made) ? made : [made]));
  }, [of]);
  return <div ref={box} className={className ?? "px-slot"} />;
}
