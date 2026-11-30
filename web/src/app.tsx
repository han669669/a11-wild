import type { Me } from "@a11-wild/shared";
import { lazy, Suspense, useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router";
import { ErrorBoundary } from "@/components/error-boundary";
import { Shell } from "@/components/shell";
import { Toaster } from "@/components/toast";
import { ApiError, api } from "@/lib/api";
import { routeModules } from "@/lib/prefetch";
import { SessionProvider } from "@/lib/session";

const Board = lazy(() => routeModules.board().then((m) => ({ default: m.Board })));
const Brand = lazy(() => routeModules.brand().then((m) => ({ default: m.Brand })));
const Brands = lazy(() => routeModules.brands().then((m) => ({ default: m.Brands })));
const Client = lazy(() => routeModules.client().then((m) => ({ default: m.Client })));
const Clients = lazy(() => routeModules.clients().then((m) => ({ default: m.Clients })));
const Concepts = lazy(() => routeModules.concepts().then((m) => ({ default: m.Concepts })));
const Connections = lazy(() => routeModules.connections().then((m) => ({ default: m.Connections })));
const Home = lazy(() => routeModules.home().then((m) => ({ default: m.Home })));
const Outreach = lazy(() => routeModules.outreach().then((m) => ({ default: m.Outreach })));
const Pack = lazy(() => routeModules.pack().then((m) => ({ default: m.Pack })));
const Packs = lazy(() => routeModules.packs().then((m) => ({ default: m.Packs })));
const Prospect = lazy(() => routeModules.prospect().then((m) => ({ default: m.Prospect })));
const Prospects = lazy(() => routeModules.prospects().then((m) => ({ default: m.Prospects })));
const Showcase = lazy(() => routeModules.showcase().then((m) => ({ default: m.Showcase })));
const SignedOut = lazy(() => routeModules.signedOut().then((m) => ({ default: m.SignedOut })));
const Spend = lazy(() => routeModules.spend().then((m) => ({ default: m.Spend })));
const Taste = lazy(() => routeModules.taste().then((m) => ({ default: m.Taste })));
const Templates = lazy(() => routeModules.templates().then((m) => ({ default: m.Templates })));

type Session = { state: "loading" } | { state: "signed-out"; failed: boolean } | { state: "signed-in"; me: Me };

const Blank = <div className="min-h-dvh" aria-busy="true" />;
const RoutePending = (
  <p className="text-body text-muted-foreground" aria-busy="true">
    Loading
  </p>
);

/** A client's pack opens with no sign-in: its link is the key. Everything else is the dashboard. */
export function App() {
  return (
    <ErrorBoundary>
      <Suspense fallback={Blank}>
        <Routes>
          <Route path="c/:token" element={<Pack />} />
          <Route path="client/:token" element={<Client />} />
          <Route path="*" element={<Dashboard />} />
        </Routes>
      </Suspense>
      <Toaster />
    </ErrorBoundary>
  );
}

function Dashboard() {
  const [session, setSession] = useState<Session>({ state: "loading" });

  useEffect(() => {
    let current = true;
    api.me().then(
      (me) => current && setSession({ state: "signed-in", me }),
      (error: unknown) =>
        current && setSession({ state: "signed-out", failed: !(error instanceof ApiError && error.status === 401) }),
    );
    return () => {
      current = false;
    };
  }, []);

  if (session.state === "loading") return Blank;
  if (session.state === "signed-out") return <SignedOut unreachable={session.failed} />;

  return (
    <SessionProvider value={session.me}>
      <Routes>
        <Route
          path="showcase"
          element={
            <ErrorBoundary>
              <Suspense fallback={Blank}>
                <Showcase />
              </Suspense>
            </ErrorBoundary>
          }
        />
        <Route element={<Shell />}>
          <Route index element={<Suspense fallback={RoutePending}><Home /></Suspense>} />
          <Route path="brands" element={<Suspense fallback={RoutePending}><Brands /></Suspense>} />
          <Route path="brands/:brandId" element={<Suspense fallback={RoutePending}><Brand /></Suspense>} />
          <Route path="batches/:batchId" element={<Suspense fallback={RoutePending}><Board /></Suspense>} />
          <Route path="batches/:batchId/concepts" element={<Suspense fallback={RoutePending}><Concepts /></Suspense>} />
          <Route path="outreach" element={<Suspense fallback={RoutePending}><Outreach /></Suspense>} />
          <Route path="outreach/prospects" element={<Suspense fallback={RoutePending}><Prospects /></Suspense>} />
          <Route path="outreach/prospects/:id" element={<Suspense fallback={RoutePending}><Prospect /></Suspense>} />
          <Route path="outreach/messages" element={<Suspense fallback={RoutePending}><Templates /></Suspense>} />
          <Route path="taste" element={<Suspense fallback={RoutePending}><Taste /></Suspense>} />
          <Route path="packs" element={<Suspense fallback={RoutePending}><Packs /></Suspense>} />
          <Route path="clients" element={<Suspense fallback={RoutePending}><Clients /></Suspense>} />
          <Route path="calibration" element={<Navigate to="/taste#calibration" replace />} />
          <Route path="spend" element={<Suspense fallback={RoutePending}><Spend /></Suspense>} />
          <Route path="connections" element={<Suspense fallback={RoutePending}><Connections /></Suspense>} />
          <Route path="*" element={<Suspense fallback={RoutePending}><Home /></Suspense>} />
        </Route>
      </Routes>
    </SessionProvider>
  );
}
