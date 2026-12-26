/**
 * Phase 5 billing against a RUNNING Convex deployment configured for the PayFast SANDBOX
 * (PAYFAST_MODE=sandbox, PayFast's published sandbox merchant, PLAN_PRO_PRICE_ZAR, APP_URL).
 * It talks to sandbox.payfast.co.za only; no real money can move. Checks:
 *   1. the pricing data and a signed checkout from the real mutation;
 *   2. PayFast's sandbox accepts that form, and rejects the same form with one value changed;
 *   3. our notification endpoint drops a forged notification, and refuses a correctly signed
 *      one that PayFast's server confirmation does not vouch for (plan stays Free).
 * Usage: CONVEX_URL=http://127.0.0.1:3210 CONVEX_SITE_URL=http://127.0.0.1:3211 pnpm smoke:billing
 */
import { randomBytes } from "node:crypto";
import { ConvexHttpClient } from "convex/browser";
import { md5Hex, notificationParamString } from "@formgrid/shared";
import { api } from "../../convex/_generated/api.js";

const url = process.env.CONVEX_URL ?? "http://127.0.0.1:3210";
const site = process.env.CONVEX_SITE_URL ?? "http://127.0.0.1:3211";
const PASS = process.env.PAYFAST_SANDBOX_PASSPHRASE ?? "jt7NOE43FZPn";
let failures = 0;
const check = (ok: boolean, label: string, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) failures++;
};
const tag = randomBytes(3).toString("hex");

const c = new ConvexHttpClient(url);
const password = randomBytes(18).toString("base64url");
const r = await c.mutation(api.auth.signUpWithUsernamePassword, {
  username: `bill_${tag}`,
  password,
});
if (r.status !== "complete") throw new Error("sign-up failed");
c.setAuth(r.tokens.accessToken);

const plans = await c.query(api.billing.plans, {});
const pro = plans.plans.find((p) => p.id === "pro");
check(
  plans.mode === "sandbox" && plans.checkoutAvailable && typeof pro?.priceZar === "number",
  "pricing data: sandbox mode, checkout available, Pro has a price",
  `mode ${plans.mode}, Pro ${pro?.priceZar}`,
);
check((await c.query(api.billing.mine, {})).plan === "free", "a new account is on Free");

const form = await c.mutation(api.billing.startCheckout, { plan: "pro" });
const fields = Object.fromEntries(form.fields);
check(
  form.action === "https://sandbox.payfast.co.za/eng/process" &&
    fields.subscription_type === "1" &&
    fields.frequency === "3",
  "checkout form posts a monthly subscription to the sandbox",
);

/** POST a form to PayFast's sandbox the way a browser would; report what came back. */
async function submit(pairs: [string, string][]) {
  const res = await fetch(form.action, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(pairs).toString(),
    redirect: "manual",
  });
  const text = await res.text();
  const location = res.headers.get("location") ?? "";
  const sigError =
    /signature/i.test(text) && /(mismatch|invalid|incorrect|does not match)/i.test(text);
  return { status: res.status, location, sigError, text };
}
const ok = await submit(form.fields);
const tampered = await submit(
  form.fields.map(([k, v]) => [k, k === "amount" || k === "recurring_amount" ? "1.00" : v]),
);
check(
  !ok.sigError && (ok.status === 200 || (ok.status >= 300 && ok.status < 400)),
  "PayFast's sandbox accepts the signed checkout",
  `HTTP ${ok.status}${ok.location ? ` → ${ok.location.slice(0, 80)}` : ""}`,
);
check(
  tampered.sigError || tampered.status >= 400,
  "PayFast's sandbox rejects the same form with the amount changed",
  `HTTP ${tampered.status}${tampered.sigError ? ", signature error" : ""}`,
);

// Our notification endpoint.
const itn = (pairs: [string, string][], pass: string) =>
  fetch(`${site}/payfast/itn`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams([
      ...pairs,
      ["signature", md5Hex(`${notificationParamString(pairs)}&passphrase=${pass}`)],
    ]).toString(),
  });
const pairs: [string, string][] = [
  ["m_payment_id", fields.m_payment_id!],
  ["pf_payment_id", `9${Date.now() % 1e8}`],
  ["payment_status", "COMPLETE"],
  ["item_name", fields.item_name!],
  ["amount_gross", fields.amount!],
  ["merchant_id", fields.merchant_id!],
  ["token", "00000000-0000-0000-0000-000000000000"],
];
const forged = await itn(pairs, "not-the-passphrase");
check(forged.status === 400, "a wrongly signed notification is refused", `HTTP ${forged.status}`);
const unconfirmed = await itn(pairs, PASS);
check(
  unconfirmed.status === 400,
  "a signed notification PayFast does not confirm is refused",
  `HTTP ${unconfirmed.status}: ${(await unconfirmed.text()).slice(0, 60)}`,
);
check((await c.query(api.billing.mine, {})).plan === "free", "the plan is still Free afterwards");

console.log(failures ? `${failures} CHECK(S) FAILED` : "ALL BILLING CHECKS PASSED");
process.exit(failures ? 1 : 0);
