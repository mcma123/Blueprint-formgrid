import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import {
  amountMatches,
  buildSubscriptionForm,
  cancelSubscriptionRequest,
  isPaidPlan,
  notificationParamString,
  notificationSignatureValid,
  parseNotification,
  parsePrice,
  payfastBaseUrl,
  PLAN_IDS,
  PLANS,
  type PaidPlanId,
  type PayfastMode,
} from "@formgrid/shared";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  action,
  env,
  httpAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import { appError, requireUser } from "./permissions";
import { audit, limitsFor, planOf, usageSince } from "./lib/governance";

/**
 * Billing (5.4.1) with PayFast monthly subscriptions. A checkout creates a pending
 * subscription and a signed form the browser posts to PayFast. PayFast then calls
 * /payfast/itn; a notification changes anything only after four checks: its signature, our
 * merchant id, the amount we asked for, and PayFast's own server confirmation ("VALID").
 * Prices come from deployment settings; nothing is charged for a plan without one.
 */

/** One month plus three days' grace for a renewal to arrive. */
const PAID_PERIOD_MS = 34 * 86_400_000;

interface PayfastConfig {
  mode: PayfastMode;
  merchantId: string;
  merchantKey: string;
  passphrase: string;
}

function payfastConfig(): PayfastConfig | null {
  const mode = env.PAYFAST_MODE?.trim();
  const merchantId = env.PAYFAST_MERCHANT_ID?.trim();
  const merchantKey = env.PAYFAST_MERCHANT_KEY?.trim();
  const passphrase = env.PAYFAST_PASSPHRASE?.trim();
  if ((mode !== "sandbox" && mode !== "live") || !merchantId || !merchantKey || !passphrase)
    return null;
  return { mode, merchantId, merchantKey, passphrase };
}

export function planPrice(plan: PaidPlanId): number | null {
  return parsePrice(plan === "pro" ? env.PLAN_PRO_PRICE_ZAR : env.PLAN_TEAM_PRICE_ZAR);
}

function appUrl(): string | null {
  const u = env.APP_URL?.trim().replace(/\/+$/, "");
  return u && /^https?:\/\/[^/\s]+$/.test(u) ? u : null;
}

const paidPlan = v.union(v.literal("pro"), v.literal("team"));

/** The plans, their limits and prices; readable without signing in (the pricing page). */
export const plans = query({
  args: {},
  handler: async (ctx) => {
    const cfg = payfastConfig();
    const userId = await getAuthUserId(ctx);
    const current = userId ? await planOf(ctx, userId) : null;
    return {
      currency: "ZAR" as const,
      mode: cfg?.mode ?? null,
      checkoutAvailable: Boolean(cfg && appUrl()),
      current,
      plans: PLAN_IDS.map((id) => ({
        ...PLANS[id],
        priceZar: isPaidPlan(id) ? planPrice(id) : 0,
      })),
    };
  },
});

/** The caller's plan, subscriptions and how much of each limit they have used. */
export const mine = query({
  args: {},
  handler: async (ctx) => {
    const user = await requireUser(ctx);
    const now = Date.now();
    const plan = await planOf(ctx, user._id, now);
    const subs = await ctx.db
      .query("subscriptions")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .order("desc")
      .take(10);
    const limits = [];
    for (const [kind, rule] of Object.entries(limitsFor(plan))) {
      const [max, windowMs] = rule!;
      const used = (
        await usageSince(ctx, user._id, kind as Doc<"usageEvents">["kind"], now - windowMs)
      ).length;
      limits.push({ kind, used, max, windowMinutes: Math.round(windowMs / 60_000) });
    }
    return {
      plan,
      limits,
      subscriptions: subs
        .filter((s) => s.status !== "abandoned")
        .map((s) => ({
          id: s._id,
          plan: s.plan,
          status: s.status,
          amount: s.amount,
          mode: s.mode,
          paidUntil: s.paidUntil ?? null,
          cancelledAt: s.cancelledAt ?? null,
          createdAt: s.createdAt,
          canCancel: s.status === "active" || s.status === "pending",
        })),
    };
  },
});

/**
 * Starts a PayFast checkout for a paid plan: returns the signed form for the browser to post.
 * Refused while another paid plan is active (cancel it first) or if the plan has no price.
 */
export const startCheckout = mutation({
  args: { plan: paidPlan },
  handler: async (ctx, { plan }) => {
    const user = await requireUser(ctx);
    const cfg = payfastConfig();
    const site = appUrl();
    if (!cfg || !site) throw appError("NOT_CONFIGURED", "payments are not set up on this server");
    const price = planPrice(plan);
    if (price === null)
      throw appError("NOT_CONFIGURED", `the ${PLANS[plan].name} plan has no price yet`);
    const subs = await ctx.db
      .query("subscriptions")
      .withIndex("by_user", (q) => q.eq("userId", user._id))
      .collect();
    if (subs.some((s) => s.status === "active"))
      throw appError(
        "INVALID_STATE",
        "you already have a paid plan; cancel it before changing plans",
      );
    const now = Date.now();
    for (const s of subs)
      if (s.status === "pending") await ctx.db.patch(s._id, { status: "abandoned" });
    const subscriptionId = await ctx.db.insert("subscriptions", {
      userId: user._id,
      plan,
      status: "pending",
      amount: price,
      mode: cfg.mode,
      createdAt: now,
    });
    const form = buildSubscriptionForm({
      ...cfg,
      returnUrl: `${site}/app/billing?checkout=return`,
      cancelUrl: `${site}/pricing?checkout=cancelled`,
      notifyUrl: env.PAYFAST_NOTIFY_URL?.trim() || `${env.CONVEX_SITE_URL}/payfast/itn`,
      paymentId: subscriptionId,
      amount: price,
      itemName: `FORMGRID ${PLANS[plan].name} (monthly)`,
      customStr1: user._id,
      customStr2: plan,
      billingDate: new Date(now).toISOString().slice(0, 10),
    });
    await audit(ctx, {
      actorId: user._id,
      action: "billing.checkout",
      detail: `${plan} at R${price.toFixed(2)}/month (${cfg.mode})`,
    });
    return { ...form, mode: cfg.mode };
  },
});

export const subscriptionById = internalQuery({
  args: { paymentId: v.string() },
  handler: async (ctx, { paymentId }) => {
    const id = ctx.db.normalizeId("subscriptions", paymentId);
    return id ? await ctx.db.get(id) : null;
  },
});

export const recordRejected = internalMutation({
  args: {
    subscriptionId: v.optional(v.id("subscriptions")),
    pfPaymentId: v.string(),
    paymentStatus: v.string(),
    amountGross: v.number(),
    reason: v.string(),
  },
  handler: async (ctx, a) => {
    await ctx.db.insert("billingEvents", { ...a, outcome: "rejected", at: Date.now() });
  },
});

/** Applies one verified notification, once (repeats of the same payment are recorded only). */
export const applyNotification = internalMutation({
  args: {
    subscriptionId: v.id("subscriptions"),
    pfPaymentId: v.string(),
    paymentStatus: v.string(),
    amountGross: v.number(),
    token: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const now = Date.now();
    const event = {
      subscriptionId: a.subscriptionId,
      pfPaymentId: a.pfPaymentId,
      paymentStatus: a.paymentStatus,
      amountGross: a.amountGross,
      at: now,
    };
    const seen = await ctx.db
      .query("billingEvents")
      .withIndex("by_pf_payment", (q) =>
        q.eq("pfPaymentId", a.pfPaymentId).eq("paymentStatus", a.paymentStatus),
      )
      .collect();
    if (seen.some((e) => e.outcome === "applied")) {
      await ctx.db.insert("billingEvents", { ...event, outcome: "duplicate" });
      return "duplicate" as const;
    }
    const sub = await ctx.db.get(a.subscriptionId);
    if (!sub) throw new Error("subscription vanished");
    let detail: string;
    switch (a.paymentStatus) {
      case "COMPLETE": {
        await ctx.db.patch(sub._id, {
          status: sub.status === "cancelled" ? "cancelled" : "active",
          lastPaymentAt: now,
          paidUntil: Math.max(sub.paidUntil ?? 0, now + PAID_PERIOD_MS),
          ...(a.token && !sub.pfToken ? { pfToken: a.token } : {}),
        });
        detail = `payment of R${a.amountGross.toFixed(2)} for ${sub.plan}`;
        break;
      }
      case "CANCELLED":
        await ctx.db.patch(sub._id, { status: "cancelled", cancelledAt: now });
        detail = `${sub.plan} subscription cancelled at PayFast`;
        break;
      case "FAILED":
        if (sub.status === "pending") await ctx.db.patch(sub._id, { status: "failed" });
        detail = `payment failed for ${sub.plan}`;
        break;
      default:
        detail = `status ${a.paymentStatus.slice(0, 40)} recorded, no change`;
    }
    await ctx.db.insert("billingEvents", { ...event, outcome: "applied" });
    await audit(ctx, { actorId: sub.userId, action: "billing.notification", detail });
    return "applied" as const;
  },
});

/** PayFast's payment notification (ITN) endpoint, routed at POST /payfast/itn. */
export const itn = httpAction(async (ctx, request) => {
  const cfg = payfastConfig();
  if (!cfg) return new Response("billing is not configured", { status: 503 });
  const body = await request.text();
  if (body.length > 20_000) return new Response("too large", { status: 413 });
  const pairs = [...new URLSearchParams(body).entries()];
  // An unsigned or wrongly signed request is dropped without touching the database.
  if (!notificationSignatureValid(pairs, cfg.passphrase)) {
    console.warn(JSON.stringify({ event: "payfast.itn.rejected", reason: "signature" }));
    return new Response("invalid signature", { status: 400 });
  }
  const n = parseNotification(pairs);
  if (!n) return new Response("missing fields", { status: 400 });
  const sub: Doc<"subscriptions"> | null = await ctx.runQuery(internal.billing.subscriptionById, {
    paymentId: n.paymentId,
  });
  const reject = async (reason: string) => {
    await ctx.runMutation(internal.billing.recordRejected, {
      ...(sub ? { subscriptionId: sub._id } : {}),
      pfPaymentId: n.pfPaymentId.slice(0, 64),
      paymentStatus: n.paymentStatus.slice(0, 40),
      amountGross: n.amountGross,
      reason,
    });
    console.warn(JSON.stringify({ event: "payfast.itn.rejected", reason }));
    return new Response("rejected", { status: 400 });
  };
  if (n.merchantId !== cfg.merchantId) return reject("merchant id does not match");
  if (!sub) return reject("unknown subscription");
  if (sub.mode !== cfg.mode) return reject(`subscription was made in ${sub.mode} mode`);
  if (!amountMatches(sub.amount, n.amountGross))
    return reject(`amount ${n.amountGross} does not match ${sub.amount}`);
  let confirmed: boolean;
  try {
    const res = await fetch(`${payfastBaseUrl(cfg.mode)}/eng/query/validate`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: notificationParamString(pairs),
    });
    confirmed = (await res.text()).trim() === "VALID";
  } catch {
    return new Response("could not confirm with PayFast; retry", { status: 503 });
  }
  if (!confirmed) return reject("PayFast did not confirm the notification");
  await ctx.runMutation(internal.billing.applyNotification, {
    subscriptionId: sub._id,
    pfPaymentId: n.pfPaymentId.slice(0, 64),
    paymentStatus: n.paymentStatus.slice(0, 40),
    amountGross: n.amountGross,
    ...(n.token ? { token: n.token.slice(0, 64) } : {}),
  });
  return new Response("OK", { status: 200 });
});

export const cancellable = internalQuery({
  args: { subscriptionId: v.id("subscriptions") },
  handler: async (ctx, { subscriptionId }) => {
    const user = await requireUser(ctx);
    const sub = await ctx.db.get(subscriptionId);
    if (!sub || sub.userId !== user._id) throw appError("NOT_FOUND", "no such subscription");
    if (sub.status !== "active" && sub.status !== "pending")
      throw appError("INVALID_STATE", "this subscription is not active");
    return sub;
  },
});

export const markCancelled = internalMutation({
  args: { subscriptionId: v.id("subscriptions"), atPayfast: v.boolean() },
  handler: async (ctx, { subscriptionId, atPayfast }) => {
    const sub = await ctx.db.get(subscriptionId);
    if (!sub) return;
    const now = Date.now();
    await ctx.db.patch(subscriptionId, {
      status: sub.status === "pending" ? "abandoned" : "cancelled",
      cancelledAt: now,
    });
    await audit(ctx, {
      actorId: sub.userId,
      action: "billing.cancel",
      detail: atPayfast
        ? `${sub.plan} cancelled; paid time runs to its end`
        : `${sub.plan} checkout abandoned before payment`,
    });
  },
});

/**
 * Cancels the caller's subscription. A paid one is cancelled at PayFast first (signed API
 * call); the plan keeps working until the month already paid for ends.
 */
export const cancel = action({
  args: { subscriptionId: v.id("subscriptions") },
  handler: async (ctx, { subscriptionId }): Promise<{ cancelled: true }> => {
    const sub: Doc<"subscriptions"> = await ctx.runQuery(internal.billing.cancellable, {
      subscriptionId,
    });
    if (sub.status === "pending" || !sub.pfToken) {
      await ctx.runMutation(internal.billing.markCancelled, { subscriptionId, atPayfast: false });
      return { cancelled: true };
    }
    const cfg = payfastConfig();
    if (!cfg) throw appError("NOT_CONFIGURED", "payments are not set up on this server");
    const req = cancelSubscriptionRequest({
      mode: cfg.mode,
      merchantId: cfg.merchantId,
      passphrase: cfg.passphrase,
      token: sub.pfToken,
      at: new Date(),
    });
    const res = await fetch(req.url, { method: req.method, headers: req.headers });
    if (!res.ok)
      throw appError(
        "INVALID_STATE",
        `PayFast did not cancel the subscription (HTTP ${res.status}); try again or contact support`,
      );
    await ctx.runMutation(internal.billing.markCancelled, { subscriptionId, atPayfast: true });
    return { cancelled: true };
  },
});
