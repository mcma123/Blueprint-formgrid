/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { registerPassword } from "@convex-dev/auth/components/password/test";
import { registerUsername } from "@convex-dev/auth/components/username/test";
import schema from "../../convex/schema";
import { api } from "../../convex/_generated/api";

export const WORKER_SECRET = "test-worker-secret-0123456789";

export function setup() {
  process.env.WORKER_SECRET = WORKER_SECRET;
  process.env.CONVEX_CLOUD_URL = "http://127.0.0.1:3210";
  delete process.env.AGENT_URL;
  delete process.env.AGENT_SECRET;
  const modules = import.meta.glob("../../convex/**/*.ts");
  const t = convexTest(schema, modules);
  registerCore(t);
  registerPassword(t);
  registerUsername(t);
  return t;
}

export async function signUp(t: ReturnType<typeof setup>, username: string) {
  const r = await t.mutation(api.auth.signUpWithUsernamePassword, {
    username,
    password: "correct horse battery staple 42",
  });
  if (r.status !== "complete") throw new Error(`sign-up failed: ${JSON.stringify(r)}`);
  return t.withIdentity(sessionIdentity(r.tokens));
}
