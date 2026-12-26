import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useConvexAuth, useMutation, useQuery } from "convex/react";
import { Check } from "lucide-react";
import { api } from "../../../../convex/_generated/api";
import { Wordmark } from "../components/brand/Wordmark";
import { Button } from "../components/ui/Button";
import { errorText } from "../lib/errors";

/** Posts PayFast's signed checkout form; the browser leaves for PayFast's payment page. */
export function postToPayfast(action: string, fields: [string, string][]) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = action;
  for (const [name, value] of fields) {
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  }
  document.body.appendChild(form);
  form.submit();
}

const rand = (n: number) =>
  `R${n.toLocaleString("en-ZA", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

const LIMIT_LABELS: [keyof PlanLimitsShape, string][] = [
  ["messagesPerMinute", "AI chat messages / minute"],
  ["jobsPer10Minutes", "Engine builds / 10 minutes"],
  ["shareLinksPerHour", "Share links / hour"],
  ["invitesPerHour", "Invitations / hour"],
];
type PlanLimitsShape = {
  messagesPerMinute: number;
  jobsPer10Minutes: number;
  shareLinksPerHour: number;
  invitesPerHour: number;
};

/** Pricing (5.4.4): the real plans and limits; prices only where the server has one set. */
export function Pricing() {
  const data = useQuery(api.billing.plans);
  const { isAuthenticated } = useConvexAuth();
  const start = useMutation(api.billing.startCheckout);
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const choose = async (plan: "pro" | "team") => {
    if (!isAuthenticated) {
      navigate(`/signin?next=${encodeURIComponent("/pricing")}`);
      return;
    }
    setBusy(plan);
    setError(null);
    try {
      const form = await start({ plan });
      postToPayfast(form.action, form.fields);
    } catch (e) {
      setError(errorText(e).message);
      setBusy(null);
    }
  };

  return (
    <main className="paper-grid min-h-screen">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center justify-between px-6">
          <Link to="/">
            <Wordmark />
          </Link>
          <nav className="label-tech flex gap-6 text-[11px] text-steel">
            <Link to="/gallery" className="hover:text-carbon">
              Gallery
            </Link>
            <Link to={isAuthenticated ? "/app/billing" : "/app"} className="hover:text-carbon">
              {isAuthenticated ? "Your plan" : "Open dashboard"}
            </Link>
          </nav>
        </div>
      </header>
      <section className="mx-auto max-w-[1200px] px-6 py-16">
        <p className="label-tech text-[11px] text-active">Pricing</p>
        <h1 className="mt-3 max-w-[800px] text-[clamp(36px,5vw,60px)] leading-[1] font-extrabold tracking-[-0.03em]">
          Every plan runs the same engine. Paid plans raise the limits.
        </h1>
        <p className="mt-5 max-w-[640px] text-[15px] leading-relaxed text-steel">
          Prices are in South African rand, billed monthly through PayFast until you cancel. No plan
          makes a design certified: engineering review is still a person's job.
        </p>
        {data?.mode === "sandbox" && (
          <p
            role="note"
            data-testid="sandbox-note"
            className="mt-6 inline-block border border-warn/60 bg-warn/10 px-3 py-2 text-[13px]"
          >
            Test mode: payments go to the PayFast sandbox and no real money moves.
          </p>
        )}
        {params.get("checkout") === "cancelled" && (
          <p className="mt-6 text-[13px] text-steel" role="status">
            Checkout cancelled. Nothing was charged.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-6 text-[13px] text-err">
            {error}
          </p>
        )}
        {!data ? (
          <p className="label-tech mt-10 text-steel">Loading plans…</p>
        ) : (
          <div className="mt-10 grid gap-5 md:grid-cols-3">
            {data.plans.map((p) => {
              const isCurrent = data.current === p.id;
              const paid = p.id !== "free";
              return (
                <article
                  key={p.id}
                  data-testid={`plan-${p.id}`}
                  className={`flex flex-col border bg-white p-6 ${isCurrent ? "border-active" : "border-line"}`}
                >
                  <div className="flex items-baseline justify-between">
                    <h2 className="text-[22px] font-bold tracking-tight">{p.name}</h2>
                    {isCurrent && (
                      <span className="label-tech text-[10px] text-active">Your plan</span>
                    )}
                  </div>
                  <p className="mt-1 text-[13px] text-steel">{p.summary}</p>
                  <p className="mt-5 text-[34px] font-extrabold tracking-tight" data-testid="price">
                    {p.priceZar === null ? (
                      <span className="text-[16px] font-semibold text-steel">
                        Price not set yet
                      </span>
                    ) : p.priceZar === 0 ? (
                      "R0"
                    ) : (
                      <>
                        {rand(p.priceZar)}
                        <span className="text-[14px] font-semibold text-steel"> / month</span>
                      </>
                    )}
                  </p>
                  <ul className="mt-5 space-y-2 text-[13px]">
                    {p.features.map((f) => (
                      <li key={f} className="flex gap-2">
                        <Check size={15} className="mt-0.5 shrink-0 text-ok" /> {f}
                      </li>
                    ))}
                  </ul>
                  <table className="mt-5 w-full text-[12px]">
                    <tbody>
                      {LIMIT_LABELS.map(([k, label]) => (
                        <tr key={k} className="border-t border-line">
                          <td className="py-1.5 text-steel">{label}</td>
                          <td className="data py-1.5 text-right">{p.limits[k]}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <div className="mt-auto pt-6">
                    {!paid ? (
                      <Link
                        to="/app"
                        className="label-tech flex h-9 items-center justify-center border border-carbon text-[11px] hover:bg-carbon hover:text-white"
                      >
                        {isAuthenticated ? "Open dashboard" : "Start free"}
                      </Link>
                    ) : (
                      <Button
                        className="w-full"
                        variant={p.id === "pro" ? "primary" : "dark"}
                        disabled={
                          isCurrent ||
                          busy !== null ||
                          p.priceZar === null ||
                          !data.checkoutAvailable
                        }
                        onClick={() => void choose(p.id as "pro" | "team")}
                      >
                        {isCurrent
                          ? "Current plan"
                          : busy === p.id
                            ? "Opening PayFast…"
                            : !data.checkoutAvailable || p.priceZar === null
                              ? "Not available yet"
                              : `Choose ${p.name}`}
                      </Button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
}
