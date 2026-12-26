import { v } from "convex/values";
import { query } from "./_generated/server";
import { appError, requireProject, requireUser } from "./permissions";
import { limitsFor, planOf, usageSince, usernameOf } from "./lib/governance";

/** Audit log (5.3.3): who changed access or state, when. Readable by project managers. */
export const forProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "manage");
    const rows = await ctx.db
      .query("auditLog")
      .withIndex("by_project_at", (q) => q.eq("projectId", projectId))
      .order("desc")
      .take(300);
    return Promise.all(
      rows.map(async (r) => ({
        ...r,
        actor: r.actorId ? await usernameOf(ctx, r.actorId) : "system",
      })),
    );
  },
});

export const forOrg = query({
  args: { orgId: v.id("organizations") },
  handler: async (ctx, { orgId }) => {
    const user = await requireUser(ctx);
    const me = await ctx.db
      .query("orgMembers")
      .withIndex("by_org_user", (q) => q.eq("orgId", orgId).eq("userId", user._id))
      .unique();
    if (!me) throw appError("NOT_FOUND", "organisation not found");
    if (me.role === "member")
      throw appError("FORBIDDEN", "only owners and admins can read the audit log");
    const rows = await ctx.db
      .query("auditLog")
      .withIndex("by_org_at", (q) => q.eq("orgId", orgId))
      .order("desc")
      .take(300);
    return Promise.all(
      rows.map(async (r) => ({
        ...r,
        actor: r.actorId ? await usernameOf(ctx, r.actorId) : "system",
      })),
    );
  },
});

/** Usage metering (5.4.2): the caller's own usage over 30 days and the current rate windows. */
export const myUsage = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const since = Date.now() - 30 * 86_400_000;
    const kinds = [
      "message",
      "job",
      "compute_ms",
      "storage_bytes",
      "share_link",
      "invite",
    ] as const;
    const totals: Record<string, number> = {};
    for (const k of kinds)
      totals[k] = (await usageSince(ctx, user._id, k, since)).reduce((a, e) => a + e.amount, 0);
    const plan = await planOf(ctx, user._id);
    const limits = [];
    for (const [k, rule] of Object.entries(limitsFor(plan))) {
      const [max, windowMs] = rule!;
      const used = (
        await usageSince(ctx, user._id, k as (typeof kinds)[number], Date.now() - windowMs)
      ).length;
      limits.push({ kind: k, used, max, windowMinutes: Math.round(windowMs / 60_000) });
    }
    return { days: 30, plan, totals, limits };
  },
});
