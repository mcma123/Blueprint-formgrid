import { PLANS, type PlanId } from "@formgrid/shared";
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

/** Per-user limits for a plan: [max events, window ms]. Counts are of usage events in the window. */
export function limitsFor(plan: PlanId): Partial<Record<UsageKind, [number, number]>> {
  const l = PLANS[plan].limits;
  return {
    message: [l.messagesPerMinute, 60_000],
    job: [l.jobsPer10Minutes, 10 * 60_000],
    share_link: [l.shareLinksPerHour, 60 * 60_000],
    invite: [l.invitesPerHour, 60 * 60_000],
  };
}

/** The free plan's limits (what every account had before plans existed). */
export const RATE_LIMITS = limitsFor("free");

/**
 * The plan that applies to a user now: a paid subscription that is active, or cancelled but
 * still inside the month already paid for. Team wins over Pro; otherwise Free.
 */
export async function planOf(
  ctx: QueryCtx,
  userId: Id<"users">,
  now = Date.now(),
): Promise<PlanId> {
  const subs = await ctx.db
    .query("subscriptions")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .order("desc")
    .take(20);
  let plan: PlanId = "free";
  for (const s of subs) {
    if ((s.status === "active" || s.status === "cancelled") && (s.paidUntil ?? 0) > now) {
      if (s.plan === "team") return "team";
      plan = "pro";
    }
  }
  return plan;
}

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
  const rule = limitsFor(await planOf(ctx, userId, now))[kind];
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
