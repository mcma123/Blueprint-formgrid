import { ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "./_generated/dataModel";
import { env, type QueryCtx } from "./_generated/server";

/**
 * Project-level authorisation (§21, task 1.3.10). Every public query and mutation that
 * touches project data calls one of these. Phase 1 rule: only the owner can read or write
 * a project. Sharing and organisation roles arrive in Phase 5.
 *
 * A project the caller may not see is reported as NOT_FOUND, never as FORBIDDEN, so ids
 * of other users' projects reveal nothing.
 */

export type AppErrorCode =
  | "UNAUTHENTICATED"
  | "ACCOUNT_DISABLED"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_STATE"
  | "NOT_CONFIGURED"
  | "FORBIDDEN"
  | "NO_CHANGE";

export function appError(
  code: AppErrorCode,
  message: string,
): ConvexError<{ code: AppErrorCode; message: string }> {
  return new ConvexError({ code, message });
}

export async function requireUser(ctx: QueryCtx): Promise<Doc<"users">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw appError("UNAUTHENTICATED", "sign in first");
  const user = await ctx.db.get(userId);
  if (!user) throw appError("UNAUTHENTICATED", "sign in first");
  if (user.accountStatus !== "active")
    throw appError("ACCOUNT_DISABLED", "this account is disabled");
  return user;
}

export async function requireProject(
  ctx: QueryCtx,
  projectId: Id<"projects">,
): Promise<{ user: Doc<"users">; project: Doc<"projects"> }> {
  const user = await requireUser(ctx);
  const project = await ctx.db.get(projectId);
  if (!project || project.ownerId !== user._id) throw appError("NOT_FOUND", "project not found");
  return { user, project };
}

/** For ids that hang off a project (jobs, revisions, artifacts): load, then check the project. */
export async function requireProjectChild<
  T extends "designJobs" | "designRevisions" | "artifacts" | "proposedChanges",
>(
  ctx: QueryCtx,
  id: Id<T>,
): Promise<{ user: Doc<"users">; project: Doc<"projects">; doc: Doc<T> }> {
  const user = await requireUser(ctx);
  const doc = (await ctx.db.get(id)) as Doc<T> | null;
  if (!doc) throw appError("NOT_FOUND", "not found");
  const project = await ctx.db.get((doc as unknown as { projectId: Id<"projects"> }).projectId);
  if (!project || project.ownerId !== user._id) throw appError("NOT_FOUND", "not found");
  return { user, project, doc };
}

/** Constant-time comparison for the worker secret. */
export function secretsEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function requireWorker(secret: string): void {
  const expected = env.WORKER_SECRET;
  if (!expected) throw appError("NOT_CONFIGURED", "WORKER_SECRET is not set on the deployment");
  if (!secretsEqual(secret, expected)) throw appError("FORBIDDEN", "bad worker credentials");
}
