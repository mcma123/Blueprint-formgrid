import { ConvexError } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import type { Doc, Id } from "./_generated/dataModel";
import { env, type QueryCtx } from "./_generated/server";

/**
 * Project-level authorisation (§21, task 1.3.10). Every public query and mutation that
 * touches project data calls one of these, naming the access it needs (Phase 5):
 *   view   – read the project, its revisions, files and reviews
 *   review – also record a review on a revision
 *   edit   – also chat with the agent, submit and modify designs, restore revisions
 *   manage – also share, invite, archive, delete and read the audit log
 * A user's role comes from owning the project, from its organisation (org owner/admin →
 * owner, member → editor) or from an accepted invite / share link (editor, reviewer, viewer);
 * the highest applies.
 *
 * A project the caller has no role on is reported as NOT_FOUND, never as FORBIDDEN, so ids
 * of other users' projects reveal nothing. A role without the needed access is FORBIDDEN.
 */

export type AppErrorCode =
  | "UNAUTHENTICATED"
  | "ACCOUNT_DISABLED"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "INVALID_STATE"
  | "NOT_CONFIGURED"
  | "FORBIDDEN"
  | "NO_CHANGE"
  | "RATE_LIMITED";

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

export type ProjectRole = "owner" | "editor" | "reviewer" | "viewer";
export type ProjectAccess = "view" | "review" | "edit" | "manage";

const RANK: Record<ProjectRole, number> = { viewer: 1, reviewer: 2, editor: 3, owner: 4 };
const GRANTS: Record<ProjectRole, readonly ProjectAccess[]> = {
  owner: ["view", "review", "edit", "manage"],
  editor: ["view", "edit"],
  reviewer: ["view", "review"],
  viewer: ["view"],
};

export function roleAllows(role: ProjectRole, need: ProjectAccess): boolean {
  return GRANTS[role].includes(need);
}

/** The caller's role on a project, or null when they have none. */
export async function projectRole(
  ctx: QueryCtx,
  project: Doc<"projects">,
  userId: Id<"users">,
): Promise<ProjectRole | null> {
  if (project.ownerId === userId) return "owner";
  const roles: ProjectRole[] = [];
  if (project.orgId) {
    const orgId = project.orgId;
    const m = await ctx.db
      .query("orgMembers")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", userId))
      .unique();
    if (m) roles.push(m.role === "member" ? "editor" : "owner");
  }
  const pm = await ctx.db
    .query("projectMembers")
    .withIndex("by_project_user", (q) => q.eq("projectId", project._id).eq("userId", userId))
    .unique();
  if (pm) roles.push(pm.role);
  if (!roles.length) return null;
  return roles.reduce((a, b) => (RANK[b] > RANK[a] ? b : a));
}

export async function requireProject(
  ctx: QueryCtx,
  projectId: Id<"projects">,
  need: ProjectAccess,
): Promise<{ user: Doc<"users">; project: Doc<"projects">; role: ProjectRole }> {
  const user = await requireUser(ctx);
  const project = await ctx.db.get(projectId);
  const role = project ? await projectRole(ctx, project, user._id) : null;
  if (!project || !role) throw appError("NOT_FOUND", "project not found");
  if (!roleAllows(role, need))
    throw appError("FORBIDDEN", `your role on this project (${role}) does not allow this`);
  return { user, project, role };
}

/** For ids that hang off a project (jobs, revisions, artifacts): load, then check the project. */
export async function requireProjectChild<
  T extends "designJobs" | "designRevisions" | "artifacts" | "proposedChanges",
>(
  ctx: QueryCtx,
  id: Id<T>,
  need: ProjectAccess,
): Promise<{ user: Doc<"users">; project: Doc<"projects">; doc: Doc<T>; role: ProjectRole }> {
  const user = await requireUser(ctx);
  const doc = (await ctx.db.get(id)) as Doc<T> | null;
  if (!doc) throw appError("NOT_FOUND", "not found");
  const project = await ctx.db.get((doc as unknown as { projectId: Id<"projects"> }).projectId);
  const role = project ? await projectRole(ctx, project, user._id) : null;
  if (!project || !role) throw appError("NOT_FOUND", "not found");
  if (!roleAllows(role, need))
    throw appError("FORBIDDEN", `your role on this project (${role}) does not allow this`);
  return { user, project, doc, role };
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
