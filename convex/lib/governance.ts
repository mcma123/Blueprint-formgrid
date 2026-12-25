import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { appError } from "../permissions";

/**
 * Phase 5 governance helpers: the audit log (5.3.3), usage metering (5.4.2) and rate limits
 * (5.4.3). Every write that changes who can see or change a project, or what a project is,
 * calls `audit`; every metered action calls `meter`, which also enforces the limit.
 */
export async function audit(
  ctx: MutationCtx,
  e: {
    projectId?: Id<"projects">;
    orgId?: Id<"organizations">;
    actorId?: Id<"users">;
    action: string;
    detail: string;
  },
): Promise<void> {
  await ctx.db.insert("auditLog", { ...e, detail: e.detail.slice(0, 500), at: Date.now() });
}

export type UsageKind = Doc<"usageEvents">["kind"];

/** Per-user limits: [max events, window ms]. Counts are of usage events in the window. */
export const RATE_LIMITS: Partial<Record<UsageKind, [number, number]>> = {
  message: [30, 60_000],
  job: [20, 10 * 60_000],
  share_link: [10, 60 * 60_000],
  invite: [30, 60 * 60_000],
};

export async function usageSince(
  ctx: QueryCtx,
  userId: Id<"users">,
  kind: UsageKind,
  since: number,
) {
  return ctx.db
    .query("usageEvents")
    .withIndex("by_user_kind_at", (q) => q.eq("userId", userId).eq("kind", kind).gte("at", since))
    .collect();
}

/** Records one metered event; throws RATE_LIMITED (and records nothing) over the limit. */
export async function meter(
  ctx: MutationCtx,
  userId: Id<"users">,
  kind: UsageKind,
  opts: { projectId?: Id<"projects">; amount?: number; limit?: boolean } = {},
): Promise<void> {
  const now = Date.now();
  const rule = RATE_LIMITS[kind];
  if (rule && opts.limit !== false) {
    const [max, windowMs] = rule;
    const used = (await usageSince(ctx, userId, kind, now - windowMs)).length;
    if (used >= max)
      throw appError(
        "RATE_LIMITED",
        `too many ${kind.replace("_", " ")} requests: at most ${max} per ${Math.round(windowMs / 60_000)} min; try again shortly`,
      );
  }
  await ctx.db.insert("usageEvents", {
    userId,
    kind,
    amount: opts.amount ?? 1,
    at: now,
    ...(opts.projectId ? { projectId: opts.projectId } : {}),
  });
}

/** Display name for audit and review records (usernames live in the auth component). */
export async function usernameOf(ctx: QueryCtx, userId: Id<"users">): Promise<string> {
  const name = await ctx.runQuery(components.authUsername.public.getUsername, { userId });
  return name ?? `user ${userId.slice(-6)}`;
}

/** The user with this username, or null (lookups are case-normalised by the component). */
export async function userByUsername(
  ctx: QueryCtx,
  username: string,
): Promise<Doc<"users"> | null> {
  const id = await ctx.runQuery(components.authUsername.public.getUserIdByUsername, {
    username: username.trim(),
  });
  if (!id) return null;
  const user = await ctx.db.get(id as Id<"users">);
  return user && user.accountStatus === "active" ? user : null;
}
