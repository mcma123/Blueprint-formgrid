import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useConvexAuth } from "convex/react";
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from "@convex-dev/auth/methods/username-password/react";
import { api } from "../../../../convex/_generated/api";
import { Wordmark } from "../components/brand/Wordmark";
import { Button } from "../components/ui/Button";
import { Input, Label } from "../components/ui/Field";
import { Tabs } from "../components/ui/Tabs";
import { takePending } from "../lib/pendingPrompt";
import { useStartDesign, useStartFromParameters } from "../lib/startDesign";
import { loadDemos } from "../lib/demo";
import { errorText } from "../lib/errors";
import type { BuildableCategory } from "../lib/format";

const MESSAGES: Record<string, string> = {
  INVALID_CREDENTIALS: "Username or password is wrong.",
  USER_NOT_FOUND: "Username or password is wrong.",
  USERNAME_TAKEN: "That username is taken.",
  PASSWORD_TOO_SHORT: "The password is too short.",
  PASSWORD_TOO_COMMON: "That password is too common. Choose another.",
  RATE_LIMITED: "Too many attempts. Wait a moment and try again.",
  USERNAME_HAS_INVALID_CHARACTERS: "The username contains characters that are not allowed.",
  USERNAME_HAS_SURROUNDING_WHITESPACE: "Remove spaces at the start or end of the username.",
};

function userMessage(e: { error: string; minimumLength?: number; retryAfterMs?: number }): string {
  if (e.error === "PASSWORD_TOO_SHORT" && e.minimumLength)
    return `Use at least ${e.minimumLength} characters.`;
  if (e.error === "RATE_LIMITED" && e.retryAfterMs)
    return `Too many attempts. Try again in ${Math.ceil(e.retryAfterMs / 1000)} s.`;
  return MESSAGES[e.error] ?? `Sign-in failed (${e.error}).`;
}

export function SignIn() {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const { signIn, pending: p1 } = useSignInWithUsernamePassword(api.auth);
  const { signUp, pending: p2 } = useSignUpWithUsernamePassword(api.auth);
  const { isAuthenticated } = useConvexAuth();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const startDesign = useStartDesign();
  const startFrom = useStartFromParameters();
  const handled = useRef(false);

  // After authentication: resume the hero prompt or remix that sent the user here.
  useEffect(() => {
    if (!isAuthenticated || handled.current) return;
    handled.current = true;
    const next = params.get("next");
    const pending = next === "compose" ? takePending() : null;
    void (async () => {
      try {
        if (pending?.remixId) {
          const d = (await loadDemos()).find((x) => x.id === pending.remixId);
          if (d) {
            await startFrom({
              name: `${d.title} (remix)`,
              category: d.category as BuildableCategory,
              componentType: d.componentType,
              parameters: d.parameters,
            });
            return;
          }
        }
        if (pending?.prompt) {
          await startDesign({
            prompt: pending.prompt,
            category: pending.category,
            meshQuality: pending.meshQuality,
          });
          return;
        }
        navigate(next && next.startsWith("/app") ? next : "/app", { replace: true });
      } catch (e) {
        setError(errorText(e).message);
        navigate("/app", { replace: true });
      }
    })();
  }, [isAuthenticated, params, navigate, startDesign, startFrom]);

  const submit = async () => {
    setError(null);
    const r =
      mode === "signin"
        ? await signIn({ username, password })
        : await signUp({ username, password });
    if (r.status === "error") {
      const ue = r.userError as { error: string; minimumLength?: number; retryAfterMs?: number };
      setError(
        ue.error === "OTHER_ERROR"
          ? "The server could not be reached. Is the backend running?"
          : userMessage(ue),
      );
    }
  };

  return (
    <main className="grid min-h-screen lg:grid-cols-2">
      <section className="relative hidden overflow-hidden bg-blueprint text-white lg:block">
        <div className="bp-grid absolute inset-0" aria-hidden />
        <div className="relative flex h-full flex-col justify-between p-12">
          <Link to="/">
            <Wordmark tone="light" />
          </Link>
          <h1 className="text-[64px] leading-[0.95] font-extrabold tracking-[-0.03em]">
            Your designs,
            <br />
            your revisions,
            <br />
            only yours.
          </h1>
          <p className="data text-[11px] text-white/75">
            Projects and files are private to your account. Download links expire after five
            minutes.
          </p>
        </div>
      </section>
      <section className="flex items-center justify-center p-6">
        <form
          className="w-full max-w-[380px]"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <Link to="/" className="mb-10 inline-block lg:hidden">
            <Wordmark />
          </Link>
          <Tabs
            tone="light"
            label="Account"
            value={mode}
            onChange={(m) => {
              setMode(m);
              setError(null);
            }}
            items={[
              { id: "signin", label: "Sign in" },
              { id: "signup", label: "Create account" },
            ]}
            className="mb-8 border-b border-line"
          />
          <div className="space-y-5">
            <div className="space-y-1.5">
              <Label htmlFor="username">Username</Label>
              <Input
                id="username"
                name="username"
                autoComplete="username"
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete={mode === "signin" ? "current-password" : "new-password"}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>
            {error && (
              <p
                role="alert"
                className="border border-err/30 bg-err/5 px-3 py-2 text-[13px] text-err"
              >
                {error}
              </p>
            )}
            <Button
              type="submit"
              variant="dark"
              size="lg"
              className="w-full"
              disabled={p1 || p2 || isAuthenticated}
            >
              {isAuthenticated
                ? "Opening your workspace…"
                : mode === "signin"
                  ? "Sign in"
                  : "Create account"}
            </Button>
          </div>
        </form>
      </section>
    </main>
  );
}
