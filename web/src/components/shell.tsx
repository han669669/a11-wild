import type { AttentionCounts } from "@a11-wild/shared";
import { ChevronDown, WifiOff } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation } from "react-router";
import { ErrorBoundary } from "@/components/error-boundary";
import { Waiting } from "@/components/page";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { AttentionProvider, type AttentionState } from "@/lib/attention";
import { prefetchRoute } from "@/lib/prefetch";
import { clearQueryCache, useQuery } from "@/lib/query";
import { useMe } from "@/lib/session";
import { useWide } from "@/lib/use-wide";
import { cn } from "@/lib/utils";

type Item = { to: string; label: string; ownerOnly?: true; memberOnly?: true; count?: keyof AttentionCounts };
/** The sections of every day. Owners use unified Clients (which includes Packs); members keep read-only Packs. */
const MAIN: readonly Item[] = [
  { to: "/", label: "Studio", count: "studio" },
  { to: "/showcase", label: "Showcase", ownerOnly: true },
  { to: "/brands", label: "Brands" },
  { to: "/outreach", label: "Outreach", ownerOnly: true, count: "outreach" },
  { to: "/packs", label: "Packs", memberOnly: true },
  { to: "/clients", label: "Clients", ownerOnly: true, count: "clients" },
];
/** Secondary sections behind "More". Calibration now lives inside Taste. */
const MORE: readonly Item[] = [
  { to: "/taste", label: "Taste", count: "taste" },
  { to: "/spend", label: "Spend" },
  { to: "/connections", label: "Connections", count: "connections" },
];
const isOpen = (item: Item, pathname: string) => (item.to === "/" ? pathname === "/" : pathname === item.to || pathname.startsWith(`${item.to}/`));

function titleForPath(pathname: string): string {
  if (pathname === "/") return "Studio";
  if (pathname.startsWith("/showcase")) return "Showcase";
  if (pathname.startsWith("/brands/")) return "Brand";
  if (pathname.startsWith("/brands")) return "Brands";
  if (pathname.startsWith("/outreach/prospects/")) return "Prospect";
  if (pathname.startsWith("/outreach/prospects")) return "Prospects";
  if (pathname.startsWith("/outreach/messages")) return "Messages";
  if (pathname.startsWith("/outreach")) return "Outreach";
  if (pathname.startsWith("/clients")) return "Clients";
  if (pathname.startsWith("/packs")) return "Packs";
  if (pathname.startsWith("/taste") || pathname.startsWith("/calibration")) return "Taste";
  if (pathname.startsWith("/spend")) return "Spend";
  if (pathname.startsWith("/connections")) return "Connections";
  if (pathname.startsWith("/batches/") && pathname.endsWith("/concepts")) return "Concepts";
  if (pathname.startsWith("/batches/")) return "Pick board";
  return "Studio";
}

const LINK = "t-interactive rounded-md px-2.5 py-1.5 text-body whitespace-nowrap";
const ON = "bg-(--tint) text-foreground";
const OFF = "text-muted-foreground hover:text-foreground";

/** The frame around every signed-in page: skip link, wordmark, sections with non-overlapping counts, offline guard, and account controls. */
export function Shell() {
  const me = useMe();
  const wide = useWide();
  const [leaving, setLeaving] = useState(false);
  const [open, setOpen] = useState(false);
  const [offline, setOffline] = useState(() => (typeof navigator !== "undefined" ? !navigator.onLine : false));
  const menu = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();

  const { value: attentionValue, error: attentionError, reload: reloadAttention } = useQuery("attention", api.attention, { staleMs: 10_000 });
  const { value: health } = useQuery("health", api.health, { staleMs: 300_000 });
  const refreshAttention = useCallback(() => {
    void reloadAttention();
  }, [reloadAttention]);

  const mine = (item: Item) => (!item.ownerOnly || me.role === "owner") && (!item.memberOnly || me.role !== "owner");
  const listed = (wide ? MORE : [...MAIN, ...MORE]).filter(mine);
  const here = listed.find((item) => isOpen(item, pathname));
  const counts = attentionValue?.counts;
  // Each section shows its own distinct waiting count (no double-counting across tabs).
  const countOf = (item: Item) => (item.count ? counts?.[item.count] : undefined);
  const behind = listed.reduce((sum, item) => sum + (countOf(item) ?? 0), 0);

  useEffect(() => {
    document.title = `${titleForPath(pathname)} · a11 wild`;
  }, [pathname]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") refreshAttention();
    };
    const onOffline = () => setOffline(true);
    const onOnline = () => {
      setOffline(false);
      refreshAttention();
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [refreshAttention]);

  useEffect(() => setOpen(false), [pathname, wide]);
  useEffect(() => {
    if (!open) return;
    const away = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
    };
  }, [open]);

  async function signOut() {
    setLeaving(true);
    clearQueryCache();
    try {
      const { redirect } = await api.logout();
      window.location.assign(redirect);
    } catch {
      window.location.assign("/");
    }
  }

  const attention = useMemo<AttentionState>(
    () => ({ value: attentionValue, error: attentionError, refresh: refreshAttention }),
    [attentionValue, attentionError, refreshAttention],
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-tooltip) focus:rounded-md focus:bg-foreground focus:px-3 focus:py-1.5 focus:text-body focus:text-background"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-(--z-sticky) border-b border-border bg-background/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-5xl items-center gap-3 px-5 md:gap-6">
          <Link to="/" onMouseEnter={() => prefetchRoute("/")} className="t-interactive shrink-0 rounded-sm text-title font-semibold tracking-tight hover:opacity-80">
            a11 <span className="text-muted-foreground">wild</span>
          </Link>
          <nav aria-label="Sections" className="flex min-w-0 flex-1 items-center gap-1">
            {wide
              ? MAIN.filter(mine).map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === "/"}
                    onMouseEnter={() => prefetchRoute(item.to)}
                    onFocus={() => prefetchRoute(item.to)}
                    className={({ isActive }) => cn(LINK, "flex shrink-0 items-center gap-1.5", isActive ? ON : OFF)}
                  >
                    {item.label}
                    <Waiting count={countOf(item)} />
                  </NavLink>
                ))
              : null}
            <div
              ref={menu}
              className={cn("relative shrink-0", !wide && "ml-auto")}
              onKeyDown={(event) => {
                if (event.key !== "Escape" || !open) return;
                setOpen(false);
                menu.current?.querySelector("button")?.focus();
              }}
            >
              <button type="button" aria-expanded={open} aria-controls="more-sections" onClick={() => setOpen((was) => !was)} className={cn(LINK, "flex items-center gap-1.5", here ? ON : OFF)}>
                {here ? here.label : wide ? "More" : "Menu"}
                <span className="sr-only">{here ? ", more sections" : wide ? ", other sections" : ", all sections"}</span>
                {open ? null : <Waiting count={behind} />}
                <ChevronDown aria-hidden className={cn("size-3.5 transition-transform duration-(--duration-fast) ease-(--ease-smooth-out) motion-reduce:transition-none", open && "rotate-180")} />
              </button>
              <ul
                id="more-sections"
                aria-hidden={!open}
                inert={!open}
                data-origin={wide ? "top-left" : "top-right"}
                className={cn(
                  "t-dropdown absolute top-full z-(--z-popover) mt-2 grid gap-0.5 rounded-lg border border-border bg-background p-1 shadow-lg",
                  wide ? "left-0 w-48" : "right-0 w-60",
                  open ? "is-open" : "is-closing",
                )}
              >
                {listed.map((item) => (
                  <li key={item.to}>
                    <NavLink
                      to={item.to}
                      end={item.to === "/"}
                      tabIndex={open ? 0 : -1}
                      onMouseEnter={() => prefetchRoute(item.to)}
                      onFocus={() => prefetchRoute(item.to)}
                      className={({ isActive }) => cn(LINK, "flex items-center justify-between gap-3", !wide && "py-2.5", isActive ? ON : OFF)}
                    >
                      {item.label}
                      <Waiting count={countOf(item)} />
                    </NavLink>
                  </li>
                ))}
                {wide ? null : (
                  <li className="mt-1 border-t border-border pt-1">
                    <p className="truncate px-2.5 pt-1.5 text-caption text-muted-foreground" title={me.email}>
                      {me.email} · {me.role}
                    </p>
                    <button type="button" disabled={leaving} tabIndex={open ? 0 : -1} onClick={signOut} className={cn(LINK, OFF, "block w-full py-2.5 text-left")}>
                      Sign out
                    </button>
                  </li>
                )}
              </ul>
            </div>
          </nav>
          {wide ? (
            <div className="flex shrink-0 items-center gap-3">
              <span className="hidden max-w-56 truncate text-caption text-muted-foreground lg:inline" title={`${me.email} · ${me.role}`}>
                {me.email} · {me.role}
              </span>
              <Button variant="tertiary" size="compact" loading={leaving} onClick={signOut}>
                Sign out
              </Button>
            </div>
          ) : null}
        </div>
      </header>
      {offline ? (
        <div className="mx-auto w-full max-w-5xl px-5 pt-4">
          <div role="status" className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 text-caption font-medium text-foreground">
            <WifiOff aria-hidden className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>You are offline. Changes cannot be saved until your connection returns.</span>
          </div>
        </div>
      ) : null}
      <main id="main-content" tabIndex={-1} className="mx-auto w-full max-w-5xl flex-1 px-5 py-10 outline-none">
        <AttentionProvider value={attention}>
          <ErrorBoundary resetKey={pathname}>
            <Outlet />
          </ErrorBoundary>
        </AttentionProvider>
      </main>
      <footer className="mx-auto w-full max-w-5xl px-5 pb-8 text-micro text-muted-foreground">
        {health?.buildId ? `Build ${health.buildId}` : null}
      </footer>
    </div>
  );
}
