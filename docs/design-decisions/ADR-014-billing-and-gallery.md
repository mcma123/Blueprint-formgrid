# ADR-014: Billing with PayFast and the community gallery

Status: accepted (2026-12-26), Phase 5 tasks 5.2.4, 5.4.1 and 5.4.4.

## Billing (PayFast)

**Choice.** The owner chose PayFast (South African, ZAR) and three plans: Free, Pro and Team.
Plans differ only in usage limits (`packages/shared/src/plans.ts`); every plan runs the same
engine pipeline. Free keeps exactly the limits every account had before plans existed.

**Prices are settings, not code.** `PLAN_PRO_PRICE_ZAR` and `PLAN_TEAM_PRICE_ZAR` are Convex
deployment settings. A plan without a price is listed as "Price not set yet" and cannot be bought,
so the code never shows or charges a price nobody chose.

**Where the rules come from.** PayFast's documentation site renders in the browser and could not
be read as text, so every rule follows PayFast's own published code:

- Payment form fields, their order, PHP-style URL encoding, MD5 signature, and passphrase
  appended last: `payfast-php-sdk` `lib/Auth.php` and `PaymentIntegrations/CustomIntegration.php`.
- Notification (ITN) checks: `PaymentIntegrations/Notification.php`.
- API request signing (sorted keys plus passphrase, `merchant-id`/`version`/`timestamp` headers,
  `?testing=true` in the sandbox): `lib/Request.php` and `Services/Subscriptions.php`.
- Subscription values (`subscription_type=1`, monthly = `frequency=3`, `cycles=0` = until
  cancelled) and the statuses `COMPLETE`, `FAILED` and `CANCELLED`: PayFast's Gravity Forms plugin
  (`PfGfForm.php`, `class-gf-payfast.php`).

MD5 is implemented in `packages/shared/src/md5.ts`, because WebCrypto has none. It is tested
against the RFC 1321 vectors and against Node's MD5, and is used for nothing but PayFast's
signature format.

**Flow.**

1. `billing.startCheckout` creates a pending subscription. Its id is the `m_payment_id`.
2. It returns a signed form, which the browser posts to PayFast.
3. PayFast calls `POST /payfast/itn` on the deployment's site URL, or on `PAYFAST_NOTIFY_URL`.

A notification changes anything only after these checks pass:

1. Its signature, with the passphrase.
   - A bad signature is dropped without any database write.
2. It names our merchant id.
3. It refers to a subscription of ours, made in the same mode.
4. Its amount is within one cent of the price we asked for.
5. PayFast's server confirmation (`/eng/query/validate`) answers `VALID`.

Each `pf_payment_id` + status pair is applied once; repeats are recorded as duplicates.

- A `COMPLETE` notification makes the plan apply for 34 days: one month plus three days' grace for
  the renewal to arrive.
- `CANCELLED` stops renewal. The paid time still runs out.
- Cancelling from FORMGRID calls PayFast's signed `PUT /subscriptions/{token}/cancel` first.

**Not done.** PayFast's SDK also compares the sender's address against PayFast's hostnames. Convex
HTTP actions cannot resolve DNS, so that check is not repeated; the server confirmation is the
authoritative check. Plan changes (Pro → Team) are cancel-then-subscribe.

**Live status (2026-12-26).** PayFast's sandbox rejects every signature for the shared test merchant
`10000100` with the passphrase published in the SDK README. This includes the README's own
example, signed independently with Node's MD5, both with and without a passphrase. So the shared
test merchant no longer matches its published credentials. The live check
(`pnpm smoke:billing`) confirms:

- The sandbox rejects tampered forms.
- Our endpoint refuses forged notifications.
- PayFast's server refuses to confirm notifications it did not send, and our endpoint then refuses
  them too.

The sandbox's acceptance of our signed checkout still needs a sandbox merchant of the owner's
own, with its ID, key and passphrase set in the deployment.

## Community gallery

1. An owner or manager offers the current revision from the studio's Share dialog.
2. An operator (`OPS_USERNAMES`) publishes it, or rejects it with a reason, on `/app/ops`.
3. Published entries are public at `/gallery`.

What a published entry exposes:

- The title and description the owner entered.
- The engine's validation status, the measured size, the parameters and the feature names.
- A signed, short-lived URL to the revision's GLB preview.

Nothing else in the project is exposed.

Publishing rules:

- Only revisions that passed the engine's checks can be offered.
- Designs built from imported files cannot be offered, because the file may not be the owner's to
  share.

Remixing:

- A remix copies the specification into a new project owned by the remixer and rebuilds it with
  the engine. It is allowed only when the owner ticked "allow remix".
- The new project records `remixedFrom`.
- The original project stays private.

The owner can withdraw an entry at any time.
