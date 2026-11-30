# Web Architecture Invariants & Verification Checklist

Every non-obvious invariant in `web/src/`, how it is enforced, and how to verify it after frontend changes.

## 1. Auth & Routing Boundary

- **Public client portal without sign-in:** `/c/:token` (`Pack`) and `/client/:token` (`Client`) mount outside `<Dashboard>` and never call `api.me()` or render `<Shell>`. The unguessable link token is the sole capability.
- **Session gate:** Every other route mounts inside `<Dashboard>`, which resolves `api.me()` before rendering `<SessionProvider>`. `useMe()` throws if called outside a signed-in session.
- **Owner-only surfaces:** `/showcase`, `/outreach*`, and `/clients` are gated in navigation (`ownerOnly: true`) and enforced server-side (`requireOwner`). `/calibration` redirects cleanly to `/taste#calibration`.
- **Code-splitting isolation:** All 18 routes load lazily via `web/src/lib/prefetch.ts` and `React.lazy` in `web/src/app.tsx`. Client portal routes never download owner dashboard chunks; `motion` (`banner.tsx`) is detached from the entry chunk.

## 2. Query Cache, Deduplication & Invalidation (`web/src/lib/query.ts`)

- **Out-of-order response protection:** Every fetch increments a monotonic per-key `seq`. Late responses whose `seq` no longer matches the cache entry are discarded and never overwrite newer data or optimistic updates.
- **In-flight deduplication:** Concurrent non-forced fetches for the same cache key coalesce onto a single in-flight `Promise` (e.g. hover prefetch + immediate click, or multiple subscribers).
- **Stale-while-revalidate without cache poisoning:** Background revalidation errors never wipe previously cached good data; `401` errors set `signedOut: true` and clear the in-flight slot so retry works.
- **Bounded memory:** Cache entries are evicted in LRU order above `MAX_ENTRIES = 64` (never evicting actively subscribed or in-flight entries).
- **Cross-route freshness on writes:** Every mutation invalidates its affected prefixes (`brands`, `brand:<id>`, `portal`, `taste`, `board:<id>`, `done:<id>`, `concepts:<id>`, `outreach:today`, `prospects:`, `attention`) via `invalidateQuery()` or `useAction()`.
- **Sign-out isolation:** `Shell.signOut()` calls `clearQueryCache()` before redirecting so no cached data survives across sessions.

## 3. Rendering & Resilience

- **Stable Context references:** `Shell` memoizes `AttentionProvider`'s value (`useMemo`) so toggling header menus or offline state does not re-render route subtrees.
- **Error isolation:** Root `<ErrorBoundary>` in `App` and route-level `<ErrorBoundary resetKey={pathname}>` in `Shell` catch unexpected render errors and automatically reset on navigation.
- **Error formatting:** `useQuery` formats errors once with `describeError(cause)`. Callers must render `error` directly and never double-wrap it in `describeError()`.
- **Toast stack & accessibility:** `web/src/lib/toast.ts` caps visible toasts at 3, deduplicates by `id`, pauses timers while hovered or focused, and mounts `aria-live="polite"` permanently at the app root.

## 4. Viewer Geometry & Browser History (`web/src/components/viewer.tsx`)

- **Scale bounds:** `pinched()` and `held()` always keep `1 <= scale <= 4`.
- **Viewport clamping:** When `scale === 1`, `held()` returns `{ scale: 1, x: 0, y: 0 }`. When zoomed (`scale > 1`), `|x| <= freeX` and `|y| <= freeY` so the image never detaches inside the viewport edge.
- **Unloaded picture safety:** `onPicture()` returns `true` when natural dimensions are `0`, so clicking before an image loads never accidentally closes the viewer.
- **Gesture separation:** `pulls(across, down)` only claims downward drags steeper than `1.2x` horizontal movement, leaving horizontal swipes to the browser scroll-snap track.

## 5. Verification Checklist

- [ ] `npm run check` passes (lint, typecheck, all unit/invariant tests, Vite web build, CDK synth, public-repo check).
- [ ] `npm run build -w @a11-wild/web` emits no `>500 kB` chunk warning and keeps route chunks split.
- [ ] `npm run test:e2e` passes all Playwright Chromium scenarios and writes repeatable `e2e-report/report.json` + `summary.md` + screenshots.
- [ ] Repeat navigation (`Studio -> Brands -> Studio -> Brands`) hits SWR cache without redundant `/api/brands` refetches inside the stale window.
- [ ] After deploy to AWS, live probes and MCP `whoami` pass.
