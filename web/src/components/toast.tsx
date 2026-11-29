import { AlertCircle, Check, X } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useRef, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import { getToastSnapshot, subscribeToasts, toast, type ToastItem } from "@/lib/toast";
import { cn } from "@/lib/utils";

/**
 * Quiet, unobtrusive confirmation toasts rendered once at the app root so they survive
 * route transitions (e.g. creating or removing a test prospect) and adapt to every surface:
 * neutral dashboard, warm `.reading` client portal, and dark `/showcase`.
 */
export function Toaster() {
  const toasts = useSyncExternalStore(subscribeToasts, getToastSnapshot, getToastSnapshot);
  const { pathname } = useLocation();
  const darkSurface = pathname === "/showcase" || pathname.startsWith("/showcase/");
  const reduced = useReducedMotion();

  return (
    <div
      aria-label="Notifications"
      aria-live="polite"
      aria-relevant="additions text"
      className="pointer-events-none fixed inset-x-0 bottom-[max(1rem,env(safe-area-inset-bottom))] z-(--z-tooltip) flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-5 sm:bottom-5 sm:items-end sm:px-0"
    >
      <AnimatePresence initial={false}>
        {toasts.map((item) => (
          <ToastPill key={item.id} item={item} dark={darkSurface} reduced={Boolean(reduced)} />
        ))}
      </AnimatePresence>
    </div>
  );
}

function ToastPill({ item, dark, reduced }: { item: ToastItem; dark: boolean; reduced: boolean }) {
  const isError = item.tone === "error";
  const hovered = useRef(false);
  const focused = useRef(false);

  function maybeResume() {
    if (!hovered.current && !focused.current) toast.resume(item.id);
  }

  return (
    <motion.div
      layout={!reduced}
      role={isError ? "alert" : "status"}
      data-toast-tone={item.tone}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 8, scale: 0.98 }}
      animate={reduced ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
      exit={reduced ? { opacity: 0 } : { opacity: 0, y: 4, scale: 0.98 }}
      transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
      onMouseEnter={() => {
        hovered.current = true;
        toast.pause(item.id);
      }}
      onMouseLeave={() => {
        hovered.current = false;
        maybeResume();
      }}
      onFocus={() => {
        focused.current = true;
        toast.pause(item.id);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          focused.current = false;
          maybeResume();
        }
      }}
      className={cn(
        "pointer-events-auto flex max-w-[min(22rem,calc(100vw-2rem))] items-center gap-2 rounded-lg border px-3 py-2 text-caption backdrop-blur-md",
        dark
          ? isError
            ? "border-red-400/25 bg-zinc-900/95 text-zinc-100 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
            : "border-white/12 bg-zinc-900/95 text-zinc-100 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
          : isError
            ? "border-destructive/25 bg-card/95 text-card-foreground shadow-[0_6px_20px_rgba(0,0,0,0.08)]"
            : "border-border bg-card/95 text-card-foreground shadow-[0_6px_20px_rgba(0,0,0,0.08)]",
      )}
    >
      {isError ? (
        <AlertCircle aria-hidden className={cn("size-3.5 shrink-0", dark ? "text-red-400" : "text-destructive")} />
      ) : (
        <Check aria-hidden className={cn("size-3.5 shrink-0", dark ? "text-emerald-400" : "text-success")} />
      )}
      <span className="min-w-0 leading-snug">{item.message}</span>
      <button
        type="button"
        onClick={() => toast.dismiss(item.id)}
        aria-label="Dismiss notification"
        className={cn(
          "-mr-1 ml-1 inline-flex size-5 shrink-0 items-center justify-center rounded transition-colors focus-visible:outline-2 focus-visible:outline-offset-1",
          dark ? "text-zinc-400 hover:bg-white/10 hover:text-zinc-100" : "text-muted-foreground hover:bg-(--hover) hover:text-foreground",
        )}
      >
        <X className="size-3" />
      </button>
    </motion.div>
  );
}
