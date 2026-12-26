import { md5Hex } from "./md5.js";

/**
 * PayFast (5.4.1): building signed subscription checkouts and checking payment notifications
 * (ITN). Every rule here follows PayFast's official PHP SDK (github.com/Payfast/payfast-php-sdk,
 * lib/Auth.php, lib/PaymentIntegrations/CustomIntegration.php and Notification.php) and, for
 * subscription values, PayFast's Gravity Forms plugin (monthly = frequency 3, cycles 0 = until
 * cancelled). Nothing here talks to the network; the caller does the server confirmation.
 */

export type PayfastMode = "sandbox" | "live";

export function payfastBaseUrl(mode: PayfastMode): string {
  return mode === "live" ? "https://www.payfast.co.za" : "https://sandbox.payfast.co.za";
}

/** The hosts PayFast's SDK accepts notifications from. */
export const PAYFAST_HOSTS = [
  "www.payfast.co.za",
  "sandbox.payfast.co.za",
  "w1w.payfast.co.za",
  "w2w.payfast.co.za",
] as const;

/** PHP's urlencode: everything but A–Z a–z 0–9 - _ . is %XX (upper case); a space is "+". */
export function phpUrlencode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase())
    .replace(/%20/g, "+");
}

/** The payment-form fields PayFast signs, in the order it documents them (SDK Auth.php). */
export const PAYFAST_FIELD_ORDER = [
  "merchant_id",
  "merchant_key",
  "return_url",
  "cancel_url",
  "notify_url",
  "notify_method",
  "name_first",
  "name_last",
  "email_address",
  "cell_number",
  "m_payment_id",
  "amount",
  "item_name",
  "item_description",
  "custom_int1",
  "custom_int2",
  "custom_int3",
  "custom_int4",
  "custom_int5",
  "custom_str1",
  "custom_str2",
  "custom_str3",
  "custom_str4",
  "custom_str5",
  "email_confirmation",
  "confirmation_address",
  "currency",
  "payment_method",
  "subscription_type",
  "billing_date",
  "recurring_amount",
  "frequency",
  "cycles",
  "subscription_notify_email",
  "subscription_notify_webhook",
  "subscription_notify_buyer",
] as const;
export type PayfastField = (typeof PAYFAST_FIELD_ORDER)[number];

/** Signature of a payment form: non-empty fields in documented order, then the passphrase. */
export function signPaymentFields(
  fields: Partial<Record<PayfastField, string>>,
  passphrase: string,
): string {
  const parts: string[] = [];
  for (const key of PAYFAST_FIELD_ORDER) {
    const raw = fields[key];
    if (raw === undefined) continue;
    const value = raw.trim();
    if (value !== "") parts.push(`${key}=${phpUrlencode(value)}`);
  }
  if (passphrase.trim() !== "") parts.push(`passphrase=${phpUrlencode(passphrase.trim())}`);
  return md5Hex(parts.join("&"));
}

/** "%.2f", as PayFast expects amounts. */
export function formatAmount(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error("amount must be above zero");
  return amount.toFixed(2);
}

export interface SubscriptionCheckout {
  mode: PayfastMode;
  merchantId: string;
  merchantKey: string;
  passphrase: string;
  returnUrl: string;
  cancelUrl: string;
  notifyUrl: string;
  /** Our reference for this checkout (echoed back on every notification). */
  paymentId: string;
  /** Monthly price in rand. */
  amount: number;
  itemName: string;
  /** Echoed back as custom_str1 / custom_str2. */
  customStr1: string;
  customStr2: string;
  /** YYYY-MM-DD of the first charge. */
  billingDate: string;
}

/** The form to POST to PayFast for a monthly subscription that runs until cancelled. */
export function buildSubscriptionForm(c: SubscriptionCheckout): {
  action: string;
  fields: [string, string][];
} {
  if (!c.passphrase.trim()) throw new Error("PayFast subscriptions require a passphrase");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.billingDate)) throw new Error("billingDate must be YYYY-MM-DD");
  const amount = formatAmount(c.amount);
  const fields: Partial<Record<PayfastField, string>> = {
    merchant_id: c.merchantId,
    merchant_key: c.merchantKey,
    return_url: c.returnUrl,
    cancel_url: c.cancelUrl,
    notify_url: c.notifyUrl,
    m_payment_id: c.paymentId,
    amount,
    item_name: c.itemName,
    custom_str1: c.customStr1,
    custom_str2: c.customStr2,
    subscription_type: "1",
    billing_date: c.billingDate,
    recurring_amount: amount,
    frequency: "3",
    cycles: "0",
  };
  const ordered: [string, string][] = [];
  for (const key of PAYFAST_FIELD_ORDER) {
    const value = fields[key];
    if (value !== undefined && value.trim() !== "") ordered.push([key, value.trim()]);
  }
  ordered.push(["signature", signPaymentFields(fields, c.passphrase)]);
  return { action: `${payfastBaseUrl(c.mode)}/eng/process`, fields: ordered };
}

/**
 * A notification's parameter string: its fields in the order received, up to (not including)
 * the signature, each as key=urlencode(value). This is also the body of the server confirmation.
 */
export function notificationParamString(pairs: [string, string][]): string {
  const parts: string[] = [];
  for (const [key, value] of pairs) {
    if (key === "signature") break;
    parts.push(`${key}=${phpUrlencode(value)}`);
  }
  return parts.join("&");
}

export function notificationSignatureValid(pairs: [string, string][], passphrase: string): boolean {
  const sig = pairs.find(([k]) => k === "signature")?.[1];
  if (!sig) return false;
  let s = notificationParamString(pairs);
  if (passphrase.trim() !== "") s += `&passphrase=${phpUrlencode(passphrase.trim())}`;
  return md5Hex(s) === sig.trim().toLowerCase();
}

export interface ParsedNotification {
  paymentStatus: string;
  paymentId: string;
  pfPaymentId: string;
  amountGross: number;
  merchantId: string;
  token?: string;
  customStr1?: string;
  customStr2?: string;
}

/** The fields FORMGRID uses; null when a required one is missing or malformed. */
export function parseNotification(pairs: [string, string][]): ParsedNotification | null {
  const get = (k: string) => pairs.find(([key]) => key === k)?.[1]?.trim();
  const paymentStatus = get("payment_status");
  const paymentId = get("m_payment_id");
  const pfPaymentId = get("pf_payment_id");
  const merchantId = get("merchant_id");
  const amountGross = Number(get("amount_gross"));
  if (!paymentStatus || !paymentId || !pfPaymentId || !merchantId || !Number.isFinite(amountGross))
    return null;
  const token = get("token");
  const customStr1 = get("custom_str1");
  const customStr2 = get("custom_str2");
  return {
    paymentStatus,
    paymentId,
    pfPaymentId,
    amountGross,
    merchantId,
    ...(token ? { token } : {}),
    ...(customStr1 ? { customStr1 } : {}),
    ...(customStr2 ? { customStr2 } : {}),
  };
}

/** PayFast's SDK accepts an amount within one cent. */
export function amountMatches(expected: number, got: number): boolean {
  return Math.abs(expected - got) <= 0.01;
}

/** PayFast API signature (SDK Auth::generateApiSignature): all fields plus passphrase, sorted by key. */
export function apiSignature(data: Record<string, string>, passphrase: string): string {
  const all: Record<string, string> = { ...data };
  if (passphrase !== "") all.passphrase = passphrase;
  return md5Hex(
    Object.keys(all)
      .filter((k) => k !== "signature")
      .sort()
      .map((k) => `${k}=${phpUrlencode(all[k]!)}`)
      .join("&"),
  );
}

/** PHP date("Y-m-d\TH:i:sO") in UTC, e.g. 2026-12-26T15:04:05+0000. */
export function apiTimestamp(at: Date): string {
  return at.toISOString().slice(0, 19) + "+0000";
}

/** The signed request that cancels a subscription (SDK Subscriptions::cancel). */
export function cancelSubscriptionRequest(c: {
  mode: PayfastMode;
  merchantId: string;
  passphrase: string;
  token: string;
  at: Date;
}): { method: "PUT"; url: string; headers: Record<string, string> } {
  if (!/^[A-Za-z0-9-]{8,64}$/.test(c.token)) throw new Error("not a PayFast subscription token");
  const headers: Record<string, string> = {
    "merchant-id": c.merchantId,
    version: "v1",
    timestamp: apiTimestamp(c.at),
  };
  headers.signature = apiSignature(headers, c.passphrase);
  const testing = c.mode === "sandbox" ? "?testing=true" : "";
  return {
    method: "PUT",
    url: `https://api.payfast.co.za/subscriptions/${c.token}/cancel${testing}`,
    headers,
  };
}
