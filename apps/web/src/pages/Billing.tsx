import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { useAction, useQuery } from "convex/react";
import { api } from "../../../../convex/_generated/api";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Wordmark } from "../components/brand/Wordmark";
import { Button } from "../components/ui/Button";
import { errorText } from "../lib/errors";

const KIND_LABEL: Record<string, string> = {
  message: "AI chat messages",
  job: "Engine builds",
  share_link: "Share links",
  invite: "Invitations",
};
const STATUS_LABEL: Record<string, string> = {
  pending: "Waiting for PayFast",
  active: "Active",
  cancelled: "Cancelled",
  failed: "Payment failed",
};
const date = (t: number) =>
  new Date(t).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });

/** The signed-in user's plan, current usage against its limits, and subscriptions. */
export function Billing() {
  const mine = useQuery(api.billing.mine);
  const cancel = useAction(api.billing.cancel);
  const [params] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const doCancel = async (id: Id<"subscriptions">) => {
    setBusy(id);
    setError(null);
    try {
      await cancel({ subscriptionId: id });
    } catch (e) {
      setError(errorText(e).message);
    }
    setBusy(null);
  };
  return (
    <div className="min-h-screen bg-[#f6f8fa]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[900px] items-center justify-between px-6">
          <Link to="/app">
            <Wordmark />
          </Link>
          <Link to="/pricing" className="label-tech text-[11px] text-steel hover:text-carbon">
            Plans and pricing
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-[900px] space-y-8 px-6 py-10">
        {params.get("checkout") === "return" && (
          <p role="status" className="border border-active/40 bg-active/5 p-3 text-[13px]">
            Back from PayFast. Your plan changes once PayFast confirms the payment to FORMGRID,
            usually within a minute; this page updates by itself.
          </p>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-err">
            {error}
          </p>
        )}
        {!mine ? (
          <p className="label-tech text-steel">Loading…</p>
        ) : (
          <>
            <section>
              <p className="label-tech text-[10.5px] text-steel">Your plan</p>
              <h1 className="mt-1 text-[36px] font-extrabold capitalize" data-testid="current-plan">
                {mine.plan}
              </h1>
            </section>
            <section>
              <h2 className="label-tech text-[10.5px] text-steel">Limits in use now</h2>
              <table className="mt-2 w-full border border-line bg-white text-[13px]">
                <tbody>
                  {mine.limits.map((l) => (
                    <tr key={l.kind} className="border-b border-line">
                      <td className="p-2">{KIND_LABEL[l.kind] ?? l.kind}</td>
                      <td className="data p-2 text-right">
                        {l.used} of {l.max} per {l.windowMinutes} min
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
            <section>
              <h2 className="label-tech text-[10.5px] text-steel">Subscriptions</h2>
              {mine.subscriptions.length === 0 ? (
                <p className="mt-2 text-[13px] text-steel">
                  None yet.{" "}
                  <Link to="/pricing" className="text-active hover:underline">
                    See the plans
                  </Link>
                  .
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {mine.subscriptions.map((s) => (
                    <li
                      key={s.id}
                      className="flex flex-wrap items-center justify-between gap-3 border border-line bg-white p-3 text-[13px]"
                    >
                      <span>
                        <b className="capitalize">{s.plan}</b> · R{s.amount.toFixed(2)}/month ·{" "}
                        {STATUS_LABEL[s.status] ?? s.status}
                        {s.mode === "sandbox" && " · test payment"}
                        {s.paidUntil !== null && ` · paid until ${date(s.paidUntil)}`}
                      </span>
                      {s.canCancel && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => void doCancel(s.id)}
                        >
                          {busy === s.id
                            ? "Cancelling…"
                            : s.status === "pending"
                              ? "Discard"
                              : "Cancel plan"}
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-3 text-[12px] text-steel">
                Cancelling stops future charges at PayFast. The plan keeps working until the month
                you paid for ends.
              </p>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
