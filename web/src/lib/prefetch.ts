import { api } from "@/lib/api";
import { prefetchQuery } from "@/lib/query";

/** Route chunk loaders shared by React.lazy in app.tsx and hover/focus prefetch in Shell. */
export const routeModules = {
  home: () => import("@/routes/home"),
  brands: () => import("@/routes/brands"),
  brand: () => import("@/routes/brand"),
  board: () => import("@/routes/board"),
  concepts: () => import("@/routes/concepts"),
  outreach: () => import("@/routes/outreach"),
  prospects: () => import("@/routes/prospects"),
  prospect: () => import("@/routes/prospect"),
  templates: () => import("@/routes/templates"),
  taste: () => import("@/routes/taste"),
  packs: () => import("@/routes/packs"),
  clients: () => import("@/routes/clients"),
  spend: () => import("@/routes/spend"),
  connections: () => import("@/routes/connections"),
  showcase: () => import("@/routes/showcase"),
  pack: () => import("@/routes/pack"),
  client: () => import("@/routes/client"),
  signedOut: () => import("@/routes/signed-out"),
} as const;

const PREFETCH_BY_PATH: Record<string, () => void> = {
  "/": () => {
    void routeModules.home();
    prefetchQuery("attention", api.attention, 10_000);
    prefetchQuery("made", api.made, 60_000);
  },
  "/showcase": () => {
    void routeModules.showcase();
    prefetchQuery("showcase", api.showcase, 30_000);
  },
  "/brands": () => {
    void routeModules.brands();
    prefetchQuery("brands", api.brands);
  },
  "/outreach": () => {
    void routeModules.outreach();
    prefetchQuery("outreach:today", api.outreachToday);
  },
  "/clients": () => {
    void routeModules.clients();
    prefetchQuery("portal", api.portal);
  },
  "/packs": () => {
    void routeModules.packs();
    prefetchQuery("packs", api.packs);
  },
  "/taste": () => {
    void routeModules.taste();
    prefetchQuery("taste", api.taste);
    prefetchQuery("calibration", api.calibration);
  },
  "/spend": () => {
    void routeModules.spend();
    prefetchQuery("spend", api.spend);
  },
  "/connections": () => {
    void routeModules.connections();
    prefetchQuery("connections", api.clients);
  },
};

/** Warms both the JS route chunk and its API data on hover/focus so navigation feels instant. */
export function prefetchRoute(to: string): void {
  PREFETCH_BY_PATH[to]?.();
}
