import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface SlidingTabOption<T extends string> {
  id: T;
  label: ReactNode;
}

/**
 * Segmented tab bar using the transitions.dev `16-tabs-sliding` recipe.
 * Moves the active pill via CSS transform + width without animating the first paint,
 * and supports roving tabindex with ArrowLeft / ArrowRight / Home / End navigation.
 */
export function SlidingTabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: readonly SlidingTabOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const mounted = useRef(false);

  const positionPill = useCallback((animate: boolean) => {
    const bar = barRef.current;
    const pill = pillRef.current;
    if (!bar || !pill) return;
    const active = bar.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!active) return;
    if (!animate) {
      const prev = pill.style.transition;
      pill.style.transition = "none";
      pill.style.transform = `translateX(${active.offsetLeft}px)`;
      pill.style.width = `${active.offsetWidth}px`;
      void pill.offsetWidth;
      pill.style.transition = prev;
    } else {
      pill.style.transform = `translateX(${active.offsetLeft}px)`;
      pill.style.width = `${active.offsetWidth}px`;
    }
  }, []);

  useLayoutEffect(() => {
    positionPill(mounted.current);
    mounted.current = true;
  }, [value, options.length, positionPill]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar) return;
    const onResize = () => positionPill(false);
    window.addEventListener("resize", onResize);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(onResize);
    observer?.observe(bar);
    return () => {
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [positionPill]);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % options.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + options.length) % options.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = options.length - 1;
    if (nextIndex === -1) return;
    event.preventDefault();
    const next = options[nextIndex];
    if (!next) return;
    onChange(next.id);
    const tabs = barRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[nextIndex]?.focus();
  }

  return (
    <div ref={barRef} role="tablist" aria-label={ariaLabel} className={cn("t-tabs", className)}>
      <span ref={pillRef} className="t-tabs-pill" aria-hidden="true" />
      {options.map((opt, index) => {
        const selected = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            role="tab"
            tabIndex={selected ? 0 : -1}
            aria-selected={selected}
            onClick={() => onChange(opt.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
            className="t-tab text-caption font-medium whitespace-nowrap"
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Collapsible panel paired with `.t-acc` (`21-accordion`).
 * Marks collapsed panels `inert` so hidden controls can never receive keyboard focus,
 * and keeps non-`keep` children mounted until the collapse transition finishes.
 */
export function AccordionPanel({
  id,
  open,
  keep,
  children,
}: {
  id?: string;
  open: boolean;
  keep?: boolean;
  children: ReactNode | (() => ReactNode);
}) {
  const [rendered, setRendered] = useState(open);

  useEffect(() => {
    if (open) {
      setRendered(true);
      return;
    }
    if (keep || !rendered) return;
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setRendered(false), reduced ? 0 : 280);
    return () => window.clearTimeout(timer);
  }, [open, keep, rendered]);

  return (
    <div
      id={id}
      className="t-acc-panel"
      aria-hidden={!open}
      inert={!open}
      onTransitionEnd={(event) => {
        if (!open && !keep && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
          setRendered(false);
        }
      }}
    >
      <div className="t-acc-panel-inner">{rendered ? (typeof children === "function" ? children() : children) : null}</div>
    </div>
  );
}
