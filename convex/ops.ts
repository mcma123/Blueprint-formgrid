import { v } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import { env, internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import { appError, requireUser, requireWorker } from "./permissions";
import { usernameOf } from "./lib/governance";
import { recordError } from "./lib/errors";

/**
 * Production monitoring (5.5): metrics computed from the job table, alert rules evaluated by a
 * cron (state changes recorded and logged), grouped errors, and worker heartbeats. Only the
 * operators named in OPS_USERNAMES can read it; nothing here exposes project contents.
 */
export async function requireOperator(ctx: QueryCtx) {
  const user = await requireUser(ctx);
  const names = (env.OPS_USERNAMES ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!names.length)
    throw appError("NOT_CONFIGURED", "no operators are configured (OPS_USERNAMES)");
  const me = (await usernameOf(ctx, user._id)).toLowerCase();
  if (!names.includes(me))
    throw appError("FORBIDDEN", "the operations dashboard is for operators only");
  return user;
}

const HOUR = 3_600_000;

function pct(sorted: number[], p: number): number | null {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

export async function computeMetrics(ctx: QueryCtx, now = Date.now()) {
  const since = now - 24 * HOUR;
  const recent: Doc<"designJobs">[] = [];
  for (const status of ["completed", "failed", "cancelled"] as const)
    recent.push(
      ...(await ctx.db
        .query("designJobs")
        .withIndex("by_status_created", (q) => q.eq("status", status).gte("createdAt", since))
        .collect()),
    );
  const queued = await ctx.db
    .query("designJobs")
    .withIndex("by_status_created", (q) => q.eq("status", "queued"))
    .collect();
  const running = await ctx.db
    .query("designJobs")
    .withIndex("by_status_created", (q) => q.eq("status", "running"))
    .collect();
  const byEngine: Record<string, { completed: number; failed: number; durations: number[] }> = {};
  for (const j of recent) {
    const e = (byEngine[j.engine] ??= { completed: 0, failed: 0, durations: [] });
    if (j.status === "completed") e.completed++;
    if (j.status === "failed") e.failed++;
    if (j.status === "completed" && j.startedAt && j.completedAt)
      e.durations.push(j.completedAt - j.startedAt);
  }
  const engines = Object.entries(byEngine).map(([engine, e]) => {
    const d = e.durations.sort((a, b) => a - b);
    const finished = e.completed + e.failed;
    return {
      engine,
      completed: e.completed,
      failed: e.failed,
      failureRate: finished ? e.failed / finished : 0,
      p50Ms: pct(d, 50),
      p95Ms: pct(d, 95),
    };
  });
  const oldestQueuedMs = queued.length ? now - Math.min(...queued.map((j) => j.createdAt)) : 0;
  const workers = (await ctx.db.query("workerHeartbeats").collect()).map((w) => ({
    workerId: w.workerId,
    service: w.service,
    version: w.version,
    lastSeen: w.lastSeen,
    alive: now - w.lastSeen < 2 * 60_000,
  }));
  return {
    at: now,
    windowHours: 24,
    queued: queued.length,
    running: running.length,
    oldestQueuedMs,
    engines,
    workers,
  };
}

export type Metrics = Awaited<ReturnType<typeof computeMetrics>>;

/** Alert rules (5.5.2). Each returns a message when it fires. */
export const ALERT_RULES: { rule: string; check: (m: Metrics) => string | null }[] = [
  {
    rule: "job_failure_rate",
    check: (m) => {
      const bad = m.engines.filter((e) => e.completed + e.failed >= 5 && e.failureRate > 0.2);
      return bad.length
        ? bad
            .map(
              (e) =>
                `${e.engine}: ${(e.failureRate * 100).toFixed(0)}% of ${e.completed + e.failed} jobs failed in 24 h`,
            )
            .join("; ")
        : null;
    },
  },
  {
    rule: "queue_stalled",
    check: (m) =>
      m.queued > 0 && m.oldestQueuedMs > 10 * 60_000
        ? `${m.queued} job(s) queued, oldest ${Math.round(m.oldestQueuedMs / 60_000)} min`
        : null,
  },
  {
    rule: "worker_down",
    check: (m) => {
      const down = m.workers.filter((w) => !w.alive && Date.now() - w.lastSeen < 24 * HOUR);
      return down.length
        ? `no heartbeat for over 2 min: ${down.map((w) => `${w.service} ${w.workerId}`).join(", ")}`
        : null;
    },
  },
];

/** Cron: evaluate rules, open or resolve alerts; each change is logged as a structured line. */
export const evaluateAlerts = internalMutation({
  args: {},
  handler: async (ctx) => {
    const m = await computeMetrics(ctx);
    const now = Date.now();
    for (const { rule, check } of ALERT_RULES) {
      const message = check(m);
      const open = await ctx.db
        .query("alerts")
        .withIndex("by_rule_status", (q) => q.eq("rule", rule).eq("status", "firing"))
        .unique();
      if (message && !open) {
        await ctx.db.insert("alerts", { rule, status: "firing", message, firedAt: now });
        console.log(
          JSON.stringify({
            level: "warn",
            service: "convex",
            event: "alert.firing",
            rule,
            message,
          }),
        );
      } else if (message && open && open.message !== message) {
        await ctx.db.patch(open._id, { message });
      } else if (!message && open) {
        await ctx.db.patch(open._id, { status: "resolved", resolvedAt: now });
        console.log(
          JSON.stringify({ level: "info", service: "convex", event: "alert.resolved", rule }),
        );
      }
    }
  },
});

export const dashboard = query({
  args: {},
  handler: async (ctx) => {
    await requireOperator(ctx);
    const metrics = await computeMetrics(ctx);
    const firing = [];
    for (const { rule } of ALERT_RULES) {
      const a = await ctx.db
        .query("alerts")
        .withIndex("by_rule_status", (q) => q.eq("rule", rule).eq("status", "firing"))
        .unique();
      if (a) firing.push(a);
    }
    const errors = await ctx.db
      .query("errorEvents")
      .withIndex("by_last_seen")
      .order("desc")
      .take(50);
    return {
      metrics,
      alerts: firing,
      rules: ALERT_RULES.map((r) => r.rule),
      errors: errors.map((e) => ({
        service: e.service,
        code: e.code,
        message: e.message,
        count: e.count,
        firstSeen: e.firstSeen,
        lastSeen: e.lastSeen,
      })),
    };
  },
});

/** Workers call this from their poll loop (≤ every 30 s). */
export const heartbeat = mutation({
  args: { secret: v.string(), workerId: v.string(), service: v.string(), version: v.string() },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    const row = await ctx.db
      .query("workerHeartbeats")
      .withIndex("by_worker", (q) => q.eq("workerId", a.workerId))
      .unique();
    const doc = {
      workerId: a.workerId.slice(0, 80),
      service: a.service.slice(0, 40),
      version: a.version.slice(0, 80),
      lastSeen: Date.now(),
    };
    if (row) await ctx.db.patch(row._id, doc);
    else await ctx.db.insert("workerHeartbeats", doc);
  },
});

/** Services report errors that are not job failures (e.g. a crashed poll loop). */
export const reportError = mutation({
  args: { secret: v.string(), service: v.string(), code: v.string(), message: v.string() },
  handler: async (ctx, a) => {
    requireWorker(a.secret);
    await recordError(ctx, a.service.slice(0, 40), {
      code: a.code.slice(0, 64),
      message: a.message.slice(0, 1000),
    });
  },
});
