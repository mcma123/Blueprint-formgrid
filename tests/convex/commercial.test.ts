import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { md5Hex, notificationParamString, signPaymentFields } from "@formgrid/shared";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { setup, signUp, WORKER_SECRET } from "./setup";

/** PayFast's published sandbox merchant (payfast-php-sdk README); test values only. */
const SANDBOX = { id: "10000100", key: "46f0cd694581a", pass: "jt7NOE43FZPn" };

async function errorCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e);
  }
  return "no error";
}

function billingEnv() {
  process.env.PAYFAST_MODE = "sandbox";
  process.env.PAYFAST_MERCHANT_ID = SANDBOX.id;
  process.env.PAYFAST_MERCHANT_KEY = SANDBOX.key;
  process.env.PAYFAST_PASSPHRASE = SANDBOX.pass;
  process.env.PLAN_PRO_PRICE_ZAR = "5.00";
  delete process.env.PLAN_TEAM_PRICE_ZAR;
  process.env.APP_URL = "http://localhost:5180";
  process.env.CONVEX_SITE_URL = "http://127.0.0.1:3211";
}
function clearBillingEnv() {
  for (const k of [
    "PAYFAST_MODE",
    "PAYFAST_MERCHANT_ID",
    "PAYFAST_MERCHANT_KEY",
    "PAYFAST_PASSPHRASE",
    "PLAN_PRO_PRICE_ZAR",
    "PLAN_TEAM_PRICE_ZAR",
    "APP_URL",
  ])
    Reflect.deleteProperty(process.env, k);
}

/** A notification as PayFast sends it, signed with the sandbox passphrase. */
function itnBody(fields: [string, string][], pass = SANDBOX.pass): string {
  const sig = md5Hex(`${notificationParamString(fields)}&passphrase=${pass}`);
  return new URLSearchParams([...fields, ["signature", sig]]).toString();
}
function itnFields(subId: string, status: string, pfId: string, amount = "5.00") {
  return [
    ["m_payment_id", subId],
    ["pf_payment_id", pfId],
    ["payment_status", status],
    ["item_name", "FORMGRID Pro (monthly)"],
    ["item_description", ""],
    ["amount_gross", amount],
    ["amount_fee", "-0.12"],
    ["amount_net", "4.88"],
    ["custom_str1", "user"],
    ["custom_str2", "pro"],
    ["merchant_id", SANDBOX.id],
    ["token", "dc0521d3-55fe-269b-fa00-b647310d760f"],
  ] as [string, string][];
}

/** Stub PayFast: the ITN server confirmation and the subscriptions API. */
function stubPayfast(confirm: "VALID" | "INVALID" = "VALID") {
  const calls: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init ? { init } : {}) });
      if (String(url).endsWith("/eng/query/validate")) return new Response(confirm);
      if (String(url).includes("api.payfast.co.za/subscriptions/"))
        return new Response(JSON.stringify({ code: 200, status: "success" }));
      return new Response("unexpected", { status: 500 });
    }),
  );
  return calls;
}

describe("billing with PayFast (5.4.1)", () => {
  beforeEach(billingEnv);
  afterEach(() => {
    clearBillingEnv();
    vi.unstubAllGlobals();
  });

  it("lists plans for visitors; a plan without a price cannot be bought", async () => {
    const t = setup();
    const p = await t.query(api.billing.plans, {});
    expect(p).toMatchObject({
      currency: "ZAR",
      mode: "sandbox",
      checkoutAvailable: true,
      current: null,
    });
    expect(p.plans.map((x) => [x.id, x.priceZar])).toEqual([
      ["free", 0],
      ["pro", 5],
      ["team", null],
    ]);
    const ann = await signUp(t, "ann");
    expect(await errorCode(ann.mutation(api.billing.startCheckout, { plan: "team" }))).toBe(
      "NOT_CONFIGURED",
    );
    clearBillingEnv();
    expect(await errorCode(ann.mutation(api.billing.startCheckout, { plan: "pro" }))).toBe(
      "NOT_CONFIGURED",
    );
    expect((await t.query(api.billing.plans, {})).checkoutAvailable).toBe(false);
  });

  it("checkout → verified payment → Pro limits; repeats, forgeries and wrong amounts change nothing", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    expect((await ann.query(api.billing.mine, {})).plan).toBe("free");

    const form = await ann.mutation(api.billing.startCheckout, { plan: "pro" });
    expect(form.action).toBe("https://sandbox.payfast.co.za/eng/process");
    const f = Object.fromEntries(form.fields);
    expect(f).toMatchObject({
      merchant_id: SANDBOX.id,
      amount: "5.00",
      recurring_amount: "5.00",
      subscription_type: "1",
      frequency: "3",
      cycles: "0",
      notify_url: "http://127.0.0.1:3211/payfast/itn",
      return_url: "http://localhost:5180/app/billing?checkout=return",
    });
    const { signature, ...unsigned } = f;
    expect(signature).toBe(signPaymentFields(unsigned, SANDBOX.pass));
    const subId = f.m_payment_id!;

    const calls = stubPayfast("VALID");
    // Unsigned / wrongly signed: refused without touching the database.
    let r = await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "900"), "not-the-passphrase"),
    });
    expect(r.status).toBe(400);
    expect(calls).toHaveLength(0);
    // Signed, but for less money than the plan costs: rejected and recorded.
    r = await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "901", "0.50")),
    });
    expect(r.status).toBe(400);
    expect((await ann.query(api.billing.mine, {})).plan).toBe("free");

    // The real thing: confirmed with PayFast, then applied.
    r = await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "1089250")),
    });
    expect(r.status).toBe(200);
    const confirmCall = calls.find((c) => c.url.endsWith("/eng/query/validate"))!;
    expect(confirmCall.url).toBe("https://sandbox.payfast.co.za/eng/query/validate");
    expect(String(confirmCall.init?.body)).not.toContain("signature");
    const mine = await ann.query(api.billing.mine, {});
    expect(mine.plan).toBe("pro");
    expect(mine.limits.find((l) => l.kind === "message")).toMatchObject({ max: 60 });
    expect(mine.subscriptions[0]).toMatchObject({ plan: "pro", status: "active", amount: 5 });

    // The same notification again is recorded as a duplicate only.
    r = await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "1089250")),
    });
    expect(r.status).toBe(200);
    await t.run(async (ctx) => {
      const ev = await ctx.db.query("billingEvents").collect();
      expect(ev.map((e) => e.outcome).sort()).toEqual(["applied", "duplicate", "rejected"]);
      const sub = await ctx.db.get(subId as Id<"subscriptions">);
      expect(sub?.pfToken).toBe("dc0521d3-55fe-269b-fa00-b647310d760f");
    });
    // A second paid plan needs the first cancelled.
    expect(await errorCode(ann.mutation(api.billing.startCheckout, { plan: "pro" }))).toBe(
      "INVALID_STATE",
    );
  });

  it("PayFast refusing to confirm leaves the plan unchanged", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const form = await ann.mutation(api.billing.startCheckout, { plan: "pro" });
    const subId = Object.fromEntries(form.fields).m_payment_id!;
    stubPayfast("INVALID");
    const r = await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "77")),
    });
    expect(r.status).toBe(400);
    expect((await ann.query(api.billing.mine, {})).plan).toBe("free");
  });

  it("cancelling calls PayFast's signed API; the paid month still applies, then Free", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const ben = await signUp(t, "ben");
    const form = await ann.mutation(api.billing.startCheckout, { plan: "pro" });
    const subId = Object.fromEntries(form.fields).m_payment_id! as Id<"subscriptions">;
    const calls = stubPayfast("VALID");
    await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "5001")),
    });
    expect(await errorCode(ben.action(api.billing.cancel, { subscriptionId: subId }))).toBe(
      "NOT_FOUND",
    );
    await ann.action(api.billing.cancel, { subscriptionId: subId });
    const put = calls.find((c) => c.url.includes("/cancel"))!;
    expect(put.url).toBe(
      "https://api.payfast.co.za/subscriptions/dc0521d3-55fe-269b-fa00-b647310d760f/cancel?testing=true",
    );
    expect(put.init?.method).toBe("PUT");
    const h = put.init?.headers as Record<string, string>;
    expect(h).toMatchObject({ "merchant-id": SANDBOX.id, version: "v1" });
    expect(h.signature).toMatch(/^[0-9a-f]{32}$/);
    let mine = await ann.query(api.billing.mine, {});
    expect(mine.subscriptions[0]?.status).toBe("cancelled");
    expect(mine.plan).toBe("pro");
    await t.run(async (ctx) => {
      await ctx.db.patch(subId, { paidUntil: Date.now() - 1 });
    });
    mine = await ann.query(api.billing.mine, {});
    expect(mine.plan).toBe("free");
    expect(mine.limits.find((l) => l.kind === "message")).toMatchObject({ max: 30 });
  });

  it("a PayFast-side cancellation notification is applied", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const form = await ann.mutation(api.billing.startCheckout, { plan: "pro" });
    const subId = Object.fromEntries(form.fields).m_payment_id!;
    stubPayfast("VALID");
    await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "COMPLETE", "1")),
    });
    await t.fetch("/payfast/itn", {
      method: "POST",
      body: itnBody(itnFields(subId, "CANCELLED", "1")),
    });
    expect((await ann.query(api.billing.mine, {})).subscriptions[0]?.status).toBe("cancelled");
  });
});

/** Build the queued job through the worker API (as apps/cad-worker does). */
async function build(
  t: ReturnType<typeof setup>,
  projectId: Id<"projects">,
  status = "geometry_validated",
) {
  const claim = await t.mutation(api.worker.claimJob, { secret: WORKER_SECRET, workerId: "w1" });
  if (!claim) throw new Error("nothing to claim");
  expect(claim.projectId).toBe(projectId);
  for (const s of ["validating", "exporting"] as const)
    await t.mutation(api.worker.reportProgress, {
      secret: WORKER_SECRET,
      workerId: "w1",
      jobId: claim.jobId,
      status: s,
      stage: s,
      message: s,
    });
  const base = `projects/${projectId}/jobs/${claim.jobId}`;
  return t.mutation(api.worker.completeJob, {
    secret: WORKER_SECRET,
    workerId: "w1",
    jobId: claim.jobId,
    engineVersion: "0.69.1",
    parameters: [{ name: "part_length", key: "length", valueMm: 100 }],
    commands: [{ command: "solid.box", params: { length: 1 } }],
    operations: [{ command: "solid.box", params: { length: 1 } }],
    features: [{ group: "body", id: 1, name: "Box1" }],
    measured: { volumeMm3: 1, bboxMin: [0, 0, 0], bboxMax: [100, 75, 35], bodyCount: 1 },
    validation: {
      status: status as "geometry_validated",
      findings: [{ check: "dimensionX", severity: "info", message: "ok" }],
    },
    files: [
      {
        kind: "native",
        storageKey: `${base}/design.sc`,
        bytes: 10,
        sha256: "a".repeat(64),
        mimeType: "application/octet-stream",
        fileName: "design.sc",
      },
      {
        kind: "glb",
        storageKey: `${base}/model.glb`,
        bytes: 10,
        sha256: "b".repeat(64),
        mimeType: "model/gltf-binary",
        fileName: "model.glb",
      },
    ],
  });
}

describe("community gallery (5.2.4)", () => {
  afterEach(() => {
    delete process.env.OPS_USERNAMES;
  });

  it("submit → moderate → public listing → remix into the remixer's own rebuilt project", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const ben = await signUp(t, "ben");
    const op = await signUp(t, "operator");
    process.env.OPS_USERNAMES = "operator";
    const projectId = await ann.mutation(api.projects.create, {
      name: "Pi case",
      category: "electronics_enclosure",
    });
    // Nothing built yet: nothing to publish.
    expect(
      await errorCode(
        ann.mutation(api.gallery.submit, {
          projectId,
          title: "Pi case",
          description: "",
          allowRemix: true,
        }),
      ),
    ).toBe("INVALID_STATE");
    await ann.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 100, width: 75, height: 35 },
    });
    await build(t, projectId);
    // Only the project's managers may offer it.
    expect(
      await errorCode(
        ben.mutation(api.gallery.submit, {
          projectId,
          title: "Mine now",
          description: "",
          allowRemix: true,
        }),
      ),
    ).toBe("NOT_FOUND");
    const id = await ann.mutation(api.gallery.submit, {
      projectId,
      title: "  Pi   case  ",
      description: "A box for a board.",
      allowRemix: true,
    });
    expect(
      await errorCode(
        ann.mutation(api.gallery.submit, {
          projectId,
          title: "Again",
          description: "",
          allowRemix: true,
        }),
      ),
    ).toBe("INVALID_STATE");
    // Pending entries are not public, and only operators moderate.
    expect(await t.query(api.gallery.published, {})).toEqual([]);
    expect(await errorCode(t.query(api.gallery.entry, { submissionId: id }))).toBe("NOT_FOUND");
    expect(
      await errorCode(
        ben.mutation(api.gallery.moderate, { submissionId: id, decision: "publish" }),
      ),
    ).toBe("FORBIDDEN");
    expect((await op.query(api.gallery.moderationQueue, {})).map((s) => s.title)).toEqual([
      "Pi case",
    ]);
    await op.mutation(api.gallery.moderate, { submissionId: id, decision: "publish" });

    const list = await t.query(api.gallery.published, {});
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      title: "Pi case",
      ownerName: "ann",
      validationStatus: "geometry_validated",
      sizeMm: [100, 75, 35],
      remixCount: 0,
    });
    const e = await t.query(api.gallery.entry, { submissionId: id });
    expect(e).toMatchObject({ hasPreview: true, features: ["Box1"] });
    // Visitors see the entry but cannot remix without signing in.
    expect(await errorCode(t.mutation(api.gallery.remix, { submissionId: id }))).toBe(
      "UNAUTHENTICATED",
    );

    const copy = await ben.mutation(api.gallery.remix, { submissionId: id });
    const p = await ben.query(api.projects.get, { projectId: copy });
    expect(p.role).toBe("owner");
    expect(p.name).toBe("Pi case (remix)");
    expect(p.remixedFrom).toBe(id);
    // The remix is queued as a build in Ben's project; Ann's project stays private to Ann.
    const { revisionId } = await build(t, copy);
    expect(revisionId).toBeTruthy();
    expect(await errorCode(ben.query(api.projects.get, { projectId }))).toBe("NOT_FOUND");
    expect((await t.query(api.gallery.published, {}))[0]?.remixCount).toBe(1);

    // Withdrawn entries leave the gallery.
    await ann.mutation(api.gallery.withdraw, { submissionId: id });
    expect(await t.query(api.gallery.published, {})).toEqual([]);
    expect(await errorCode(ben.mutation(api.gallery.remix, { submissionId: id }))).toBe(
      "NOT_FOUND",
    );
  });

  it("respects 'no remix', rejects with a reason, and refuses failed designs", async () => {
    const t = setup();
    const ann = await signUp(t, "ann");
    const ben = await signUp(t, "ben");
    const op = await signUp(t, "operator");
    process.env.OPS_USERNAMES = "operator";
    const projectId = await ann.mutation(api.projects.create, {
      name: "Plate",
      category: "electronics_enclosure",
    });
    await ann.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 100, width: 75, height: 35 },
    });
    await build(t, projectId, "validation_failed");
    expect(
      await errorCode(
        ann.mutation(api.gallery.submit, {
          projectId,
          title: "Plate",
          description: "",
          allowRemix: false,
        }),
      ),
    ).toBe("INVALID_STATE");
    await ann.mutation(api.specifications.submitManual, {
      projectId,
      componentType: "box",
      parameters: { length: 100, width: 75, height: 30 },
    });
    await build(t, projectId);
    const id = await ann.mutation(api.gallery.submit, {
      projectId,
      title: "Plate",
      description: "",
      allowRemix: false,
    });
    expect(
      await errorCode(op.mutation(api.gallery.moderate, { submissionId: id, decision: "reject" })),
    ).toBe("INVALID_INPUT");
    await op.mutation(api.gallery.moderate, {
      submissionId: id,
      decision: "reject",
      reason: "Please add a description.",
    });
    expect((await ann.query(api.gallery.forProject, { projectId }))[0]).toMatchObject({
      status: "rejected",
      rejectReason: "Please add a description.",
    });
    const id2 = await ann.mutation(api.gallery.submit, {
      projectId,
      title: "Plate",
      description: "A plain plate.",
      allowRemix: false,
    });
    await op.mutation(api.gallery.moderate, { submissionId: id2, decision: "publish" });
    expect(await errorCode(ben.mutation(api.gallery.remix, { submissionId: id2 }))).toBe(
      "FORBIDDEN",
    );
  });
});

void internal;
