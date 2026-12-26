import { ConvexAuthProvider } from "@convex-dev/auth/react";
import { useConvexAuth } from "convex/react";
import { createBrowserRouter, Navigate, Outlet, RouterProvider, useLocation } from "react-router";
import { api } from "../../../convex/_generated/api";
import { convex } from "./lib/convex";
import { Landing } from "./pages/Landing";
import { SignIn } from "./pages/SignIn";
import { Dashboard } from "./pages/Dashboard";
import { RouteError } from "./pages/RouteError";
import { lazy, Suspense, type ReactNode } from "react";

const Studio = lazy(() => import("./pages/studio/Studio").then((m) => ({ default: m.Studio })));
const DemoProject = lazy(() =>
  import("./pages/DemoProject").then((m) => ({ default: m.DemoProject })),
);

const wait = (el: ReactNode) => (
  <Suspense
    fallback={
      <div className="flex h-screen items-center justify-center bg-workspace label-tech text-white/60">
        Loading workspace…
      </div>
    }
  >
    {el}
  </Suspense>
);
import { Docs } from "./pages/Docs";
import { Join } from "./pages/Join";
const TrainHome = lazy(() =>
  import("./pages/train/TrainHome").then((m) => ({ default: m.TrainHome })),
);
const Recreation = lazy(() =>
  import("./pages/train/Recreation").then((m) => ({ default: m.Recreation })),
);
const Ops = lazy(() => import("./pages/Ops").then((m) => ({ default: m.Ops })));
const Gallery = lazy(() => import("./pages/Gallery").then((m) => ({ default: m.Gallery })));
const GalleryEntry = lazy(() =>
  import("./pages/Gallery").then((m) => ({ default: m.GalleryEntry })),
);
const Pricing = lazy(() => import("./pages/Pricing").then((m) => ({ default: m.Pricing })));
const Billing = lazy(() => import("./pages/Billing").then((m) => ({ default: m.Billing })));

function RequireAuth() {
  const { isLoading, isAuthenticated } = useConvexAuth();
  const location = useLocation();
  if (isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-workspace label-tech text-white/60">
        Checking session…
      </div>
    );
  }
  if (!isAuthenticated)
    return <Navigate to={`/signin?next=${encodeURIComponent(location.pathname)}`} replace />;
  return <Outlet />;
}

const router = createBrowserRouter([
  {
    errorElement: <RouteError />,
    children: [
      { path: "/", element: <Landing /> },
      { path: "/signin", element: <SignIn /> },
      { path: "/docs", element: <Docs /> },
      { path: "/demo/:demoId", element: wait(<DemoProject />) },
      { path: "/gallery", element: wait(<Gallery />) },
      { path: "/gallery/:entryId", element: wait(<GalleryEntry />) },
      { path: "/pricing", element: wait(<Pricing />) },
      {
        element: <RequireAuth />,
        children: [
          { path: "/app", element: <Dashboard /> },
          { path: "/app/p/:projectId", element: wait(<Studio />) },
          { path: "/app/join/:token", element: <Join /> },
          { path: "/app/ops", element: wait(<Ops />) },
          { path: "/app/billing", element: wait(<Billing />) },
          { path: "/app/train", element: wait(<TrainHome />) },
          { path: "/app/train/:projectId", element: wait(<Recreation />) },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
]);

export function App() {
  return (
    <ConvexAuthProvider
      client={convex}
      api={{
        refreshSession: api.auth.refreshSession,
        signOut: api.auth.signOut,
        isAuthenticated: api.auth.isAuthenticated,
      }}
    >
      <RouterProvider router={router} />
    </ConvexAuthProvider>
  );
}
