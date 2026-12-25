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
const Ops = lazy(() => import("./pages/Ops").then((m) => ({ default: m.Ops })));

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
      {
        element: <RequireAuth />,
        children: [
          { path: "/app", element: <Dashboard /> },
          { path: "/app/p/:projectId", element: wait(<Studio />) },
          { path: "/app/join/:token", element: <Join /> },
          { path: "/app/ops", element: wait(<Ops />) },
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
