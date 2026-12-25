import { useEffect, useState } from "react";
import { isRouteErrorResponse, Link, useRouteError } from "react-router";
import { errorText } from "../lib/errors";
import { buttonVariants } from "../components/ui/Button";

/**
 * Route-level error screen. A failed query (for example a backend timeout) should leave the
 * user a way forward, not a stack trace. Shows the machine-readable code (§19) and the message;
 * a timeout is retried once, visibly with a countdown and at most once a minute; nothing claims
 * success.
 */
export function RouteError() {
  const err = useRouteError();
  const { code, message } = isRouteErrorResponse(err)
    ? { code: `HTTP_${err.status}`, message: err.statusText || "Page not available" }
    : errorText(err);
  const timeout = /timed out/i.test(message);
  // A timeout is usually transient: reload once by itself, at most once a minute (bounded).
  const [retryIn, setRetryIn] = useState<number | null>(null);
  useEffect(() => {
    if (!timeout) return;
    const last = Number(sessionStorage.getItem("fg-auto-retry") ?? 0);
    if (Date.now() - last < 60_000) return;
    sessionStorage.setItem("fg-auto-retry", String(Date.now()));
    setRetryIn(4);
    const tick = setInterval(() => setRetryIn((n) => (n === null ? null : n - 1)), 1000);
    const go = setTimeout(() => window.location.reload(), 4000);
    return () => {
      clearInterval(tick);
      clearTimeout(go);
    };
  }, [timeout]);
  return (
    <main className="flex min-h-screen items-center justify-center bg-workspace p-6 text-white">
      <div className="w-full max-w-lg border border-white/15 bg-[#1C1F24] p-6" role="alert">
        <p className="label-tech text-[10px] text-err">ERROR · {timeout ? "TIMEOUT" : code}</p>
        <h1 className="mt-2 text-xl font-semibold">This view could not be loaded.</h1>
        <p className="mt-3 text-sm text-white/70">{message}</p>
        {timeout && (
          <p className="mt-2 text-sm text-white/60">
            The server did not answer in time. Your project and its revisions are stored; reloading
            usually works once the server is less busy.
            {retryIn !== null && retryIn > 0 && ` Retrying automatically in ${retryIn} s.`}
          </p>
        )}
        <div className="mt-6 flex gap-2">
          <button
            type="button"
            onClick={() => window.location.reload()}
            className={buttonVariants({ variant: "primary", size: "sm" })}
          >
            Reload
          </button>
          <Link to="/app" className={buttonVariants({ variant: "ws", size: "sm" })}>
            Back to projects
          </Link>
        </div>
      </div>
    </main>
  );
}
