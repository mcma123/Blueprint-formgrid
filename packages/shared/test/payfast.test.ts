import { describe, expect, it } from "vitest";
import {
  amountMatches,
  cancelSubscriptionRequest,
  buildSubscriptionForm,
  md5Hex,
  notificationParamString,
  notificationSignatureValid,
  parseNotification,
  parsePrice,
  phpUrlencode,
  PLANS,
} from "../src/index.js";

/** Reference digests computed once with Node's crypto.createHash("md5"). */
const NODE_MD5: Record<string, string> = {
  x55: "04364420e25c512fd958a70738aa8f72",
  x56: "668a72d5ba17f08e62dabcafad6db14b",
  x63: "7dc2ca208106a2f703567bdff99d8981",
  x64: "c1bb4f81d892b2d57947682aeb252456",
  x65: "1bc932052302d074bdec39795fe00cf6",
  x119: "ab347a5f68c8a443cfcddc633f12c24f",
  x120: "fb98667f98096de92620b64f46e1c5b5",
  x1000: "398533d48111e9f664b1f64cb10c4b63",
  utf: "e98774d5f8eec5f787c1f2507d8d52f6",
  form: "8c6d90c0b0af87e4a06af61f0608c687",
};

describe("md5 (RFC 1321)", () => {
  it("matches the RFC test suite", () => {
    expect(md5Hex("")).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5Hex("a")).toBe("0cc175b9c0f1b6a831c399e269772661");
    expect(md5Hex("abc")).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5Hex("message digest")).toBe("f96b697d7cb7938d525a2f31aaf161d0");
    expect(
      md5Hex("12345678901234567890123456789012345678901234567890123456789012345678901234567890"),
    ).toBe("57edf4a22be3c955ac49da2e2107b67a");
  });
  it("matches Node's MD5 across block boundaries and non-ASCII text", () => {
    for (const n of [55, 56, 63, 64, 65, 119, 120, 1000]) {
      const s = "x".repeat(n);
      expect(md5Hex(s)).toBe(NODE_MD5[`x${n}`]);
    }
    expect(md5Hex("Résumé – ✓ 日本")).toBe(NODE_MD5.utf);
  });
});

describe("PHP urlencode", () => {
  it("encodes like PHP: space as +, only -_. left bare, upper-case hex", () => {
    expect(phpUrlencode("a b")).toBe("a+b");
    expect(phpUrlencode("https://x.test/a?b=c&d")).toBe("https%3A%2F%2Fx.test%2Fa%3Fb%3Dc%26d");
    expect(phpUrlencode("-_.~!*'()")).toBe("-_.%7E%21%2A%27%28%29");
  });
});

const base = {
  mode: "sandbox" as const,
  merchantId: "10000100",
  merchantKey: "46f0cd694581a",
  passphrase: "jt7NOE43FZPn",
  returnUrl: "http://localhost:5180/app/billing?status=return",
  cancelUrl: "http://localhost:5180/pricing?status=cancelled",
  notifyUrl: "https://example.test/payfast/itn",
  paymentId: "sub_123",
  amount: 5,
  itemName: "FORMGRID Pro (monthly)",
  customStr1: "user_1",
  customStr2: "pro",
  billingDate: "2026-12-26",
};

describe("subscription checkout form", () => {
  it("posts to the sandbox, in documented order, signed over the encoded fields plus passphrase", () => {
    const form = buildSubscriptionForm(base);
    expect(form.action).toBe("https://sandbox.payfast.co.za/eng/process");
    const keys = form.fields.map(([k]) => k);
    expect(keys).toEqual([
      "merchant_id",
      "merchant_key",
      "return_url",
      "cancel_url",
      "notify_url",
      "m_payment_id",
      "amount",
      "item_name",
      "custom_str1",
      "custom_str2",
      "subscription_type",
      "billing_date",
      "recurring_amount",
      "frequency",
      "cycles",
      "signature",
    ]);
    const f = Object.fromEntries(form.fields);
    expect(f).toMatchObject({
      amount: "5.00",
      recurring_amount: "5.00",
      frequency: "3",
      cycles: "0",
    });
    // Independent construction of the string PayFast's SDK signs.
    const expected =
      "merchant_id=10000100&merchant_key=46f0cd694581a" +
      "&return_url=http%3A%2F%2Flocalhost%3A5180%2Fapp%2Fbilling%3Fstatus%3Dreturn" +
      "&cancel_url=http%3A%2F%2Flocalhost%3A5180%2Fpricing%3Fstatus%3Dcancelled" +
      "&notify_url=https%3A%2F%2Fexample.test%2Fpayfast%2Fitn" +
      "&m_payment_id=sub_123&amount=5.00&item_name=FORMGRID+Pro+%28monthly%29" +
      "&custom_str1=user_1&custom_str2=pro&subscription_type=1&billing_date=2026-12-26" +
      "&recurring_amount=5.00&frequency=3&cycles=0&passphrase=jt7NOE43FZPn";
    expect(md5Hex(expected)).toBe(NODE_MD5.form);
    expect(f.signature).toBe(NODE_MD5.form);
  });
  it("refuses a subscription without a passphrase, and bad amounts or dates", () => {
    expect(() => buildSubscriptionForm({ ...base, passphrase: " " })).toThrow(/passphrase/);
    expect(() => buildSubscriptionForm({ ...base, amount: 0 })).toThrow(/amount/);
    expect(() => buildSubscriptionForm({ ...base, billingDate: "26/12/2026" })).toThrow(/YYYY/);
  });
  it("uses the live host only in live mode", () => {
    expect(buildSubscriptionForm({ ...base, mode: "live" }).action).toBe(
      "https://www.payfast.co.za/eng/process",
    );
  });
});

describe("payment notifications (ITN)", () => {
  const pairs: [string, string][] = [
    ["m_payment_id", "sub_123"],
    ["pf_payment_id", "1089250"],
    ["payment_status", "COMPLETE"],
    ["item_name", "FORMGRID Pro (monthly)"],
    ["item_description", ""],
    ["amount_gross", "5.00"],
    ["amount_fee", "-0.12"],
    ["amount_net", "4.88"],
    ["custom_str1", "user_1"],
    ["custom_str2", "pro"],
    ["merchant_id", "10000100"],
    ["token", "dc0521d3-55fe-269b-fa00-b647310d760f"],
  ];
  const signed = (p: [string, string][], pass = "jt7NOE43FZPn"): [string, string][] => [
    ...p,
    ["signature", md5Hex(`${notificationParamString(p)}&passphrase=${pass}`)],
  ];

  it("accepts a correctly signed notification and reads its fields", () => {
    const n = signed(pairs);
    expect(notificationSignatureValid(n, "jt7NOE43FZPn")).toBe(true);
    expect(parseNotification(n)).toMatchObject({
      paymentStatus: "COMPLETE",
      paymentId: "sub_123",
      pfPaymentId: "1089250",
      amountGross: 5,
      merchantId: "10000100",
      token: "dc0521d3-55fe-269b-fa00-b647310d760f",
      customStr2: "pro",
    });
  });
  it("keeps empty fields in the signed string, in received order", () => {
    expect(notificationParamString(pairs)).toContain("&item_description=&amount_gross=5.00&");
  });
  it("rejects tampering, a wrong passphrase and a missing signature", () => {
    const n = signed(pairs);
    const tampered = n.map(([k, v]) => [k, k === "amount_gross" ? "0.01" : v] as [string, string]);
    expect(notificationSignatureValid(tampered, "jt7NOE43FZPn")).toBe(false);
    expect(notificationSignatureValid(n, "wrong")).toBe(false);
    expect(notificationSignatureValid(pairs, "jt7NOE43FZPn")).toBe(false);
  });
  it("returns null when required fields are missing", () => {
    expect(parseNotification(pairs.filter(([k]) => k !== "pf_payment_id"))).toBeNull();
  });
  it("compares amounts to the cent", () => {
    expect(amountMatches(199, 199.01)).toBe(true);
    expect(amountMatches(199, 198.5)).toBe(false);
  });
});

describe("plans", () => {
  it("free keeps the limits FORMGRID had before plans", () => {
    expect(PLANS.free.limits).toEqual({
      messagesPerMinute: 30,
      jobsPer10Minutes: 20,
      shareLinksPerHour: 10,
      invitesPerHour: 30,
    });
  });
  it("reads only plain positive prices", () => {
    expect(parsePrice("199")).toBe(199);
    expect(parsePrice("199.50")).toBe(199.5);
    expect(parsePrice(undefined)).toBeNull();
    expect(parsePrice("0")).toBeNull();
    expect(parsePrice("R199")).toBeNull();
    expect(parsePrice("1e3")).toBeNull();
  });
});

describe("PayFast API requests", () => {
  it("signs headers plus passphrase sorted by key, and flags sandbox calls", () => {
    const req = cancelSubscriptionRequest({
      mode: "sandbox",
      merchantId: "10000100",
      passphrase: "jt7NOE43FZPn",
      token: "dc0521d3-55fe-269b-fa00-b647310d760f",
      at: new Date("2026-12-26T15:04:05Z"),
    });
    expect(req.url).toBe(
      "https://api.payfast.co.za/subscriptions/dc0521d3-55fe-269b-fa00-b647310d760f/cancel?testing=true",
    );
    expect(req.headers.timestamp).toBe("2026-12-26T15:04:05+0000");
    expect(req.headers.signature).toBe(
      md5Hex(
        "merchant-id=10000100&passphrase=jt7NOE43FZPn&timestamp=2026-12-26T15%3A04%3A05%2B0000&version=v1",
      ),
    );
  });
  it("refuses a malformed token", () => {
    expect(() =>
      cancelSubscriptionRequest({
        mode: "sandbox",
        merchantId: "1",
        passphrase: "p",
        token: "../x",
        at: new Date(),
      }),
    ).toThrow(/token/);
  });
});
