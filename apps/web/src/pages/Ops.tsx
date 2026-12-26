import { useMutation, useQuery } from "convex/react";
import { useState } from "react";
import type { Id } from "../../../../convex/_generated/dataModel";
import { Link } from "react-router";
import { api } from "../../../../convex/_generated/api";
import { Wordmark } from "../components/brand/Wordmark";
import { errorText } from "../lib/errors";
import { relativeTime } from "../lib/format";
import { Component, type ReactNode } from "react";

class Guard extends Component<{ children: ReactNode }, { error: unknown }> {
  override state = { error: null as unknown };
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }
  override render() {
    if (this.state.error)
      return (
        <p className="p-6 text-[14px]">
          {errorText(this.state.error).message}.{" "}
          <Link to="/app" className="text-active hover:underline">
            Back to projects
          </Link>
        </p>
      );
    return this.props.children;
  }
}

const ms = (n: number | null) =>
  n === null ? "—" : n < 1000 ? `${n} ms` : `${(n / 1000).toFixed(1)} s`;

function Dashboard() {
  const d = useQuery(api.ops.dashboard);
  if (!d) return <p className="label-tech p-6 text-steel">Loading metrics…</p>;
  const m = d.metrics;
  return (
    <main className="mx-auto max-w-[1200px] space-y-8 px-6 py-8">
      <section>
        <h2 className="label-tech text-[10.5px] text-steel">Alerts</h2>
        {d.alerts.length ? (
          <ul className="mt-2 space-y-1">
            {d.alerts.map((a) => (
              <li
                key={a._id}
                className="border border-err/50 bg-err/5 p-2 text-[13px]"
                data-testid="alert"
              >
                <b>{a.rule}</b>: {a.message}{" "}
                <span className="data text-[11px] text-steel">since {relativeTime(a.firedAt)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-[13px] text-ok" data-testid="no-alerts">
            No alert is firing ({d.rules.join(", ")} checked every minute).
          </p>
        )}
      </section>
      <section className="grid gap-4 sm:grid-cols-4">
        {[
          ["Queued", m.queued],
          ["Running", m.running],
          ["Oldest queued", ms(m.oldestQueuedMs || null)],
          ["Workers alive", `${m.workers.filter((w) => w.alive).length} of ${m.workers.length}`],
        ].map(([k, v]) => (
          <div key={String(k)} className="border border-line bg-white p-4">
            <div className="label-tech text-[10px] text-steel">{k}</div>
            <div className="data mt-1 text-[24px] font-semibold">{v}</div>
          </div>
        ))}
      </section>
      <section>
        <h2 className="label-tech text-[10.5px] text-steel">Jobs, last {m.windowHours} h</h2>
        <table className="data mt-2 w-full border border-line bg-white text-[12.5px]">
          <thead>
            <tr className="border-b border-line text-left text-steel">
              <th className="p-2">Engine</th>
              <th>Completed</th>
              <th>Failed</th>
              <th>Failure rate</th>
              <th>p50</th>
              <th>p95</th>
            </tr>
          </thead>
          <tbody>
            {m.engines.map((e) => (
              <tr key={e.engine} className="border-b border-line">
                <td className="p-2">{e.engine}</td>
                <td>{e.completed}</td>
                <td>{e.failed}</td>
                <td>{(e.failureRate * 100).toFixed(1)}%</td>
                <td>{ms(e.p50Ms)}</td>
                <td>{ms(e.p95Ms)}</td>
              </tr>
            ))}
            {!m.engines.length && (
              <tr>
                <td className="p-2 text-steel" colSpan={6}>
                  No jobs finished in the window.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
      <section>
        <h2 className="label-tech text-[10.5px] text-steel">Workers</h2>
        <ul className="data mt-2 text-[12.5px]">
          {m.workers.map((w) => (
            <li key={w.workerId}>
              <span className={w.alive ? "text-ok" : "text-err"}>●</span> {w.service} {w.workerId} ·{" "}
              {w.version} · seen {relativeTime(w.lastSeen)}
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="label-tech text-[10.5px] text-steel">Errors (grouped)</h2>
        <table className="mt-2 w-full border border-line bg-white text-[12.5px]">
          <tbody>
            {d.errors.map((e, i) => (
              <tr key={i} className="border-b border-line align-top">
                <td className="data p-2">{e.service}</td>
                <td className="data">{e.code}</td>
                <td className="p-2">{e.message}</td>
                <td className="data whitespace-nowrap p-2">
                  ×{e.count} · last {relativeTime(e.lastSeen)}
                </td>
              </tr>
            ))}
            {!d.errors.length && (
              <tr>
                <td className="p-2 text-steel">No errors recorded.</td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </main>
  );
}

/** Community gallery moderation (5.2.4): publish or reject offered designs. */
function Moderation() {
  const queue = useQuery(api.gallery.moderationQueue);
  const moderate = useMutation(api.gallery.moderate);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [err, setErr] = useState<string | null>(null);
  const decide = async (id: Id<"gallerySubmissions">, decision: "publish" | "reject") => {
    setErr(null);
    try {
      await moderate({
        submissionId: id,
        decision,
        ...(decision === "reject" ? { reason: reasons[id] ?? "" } : {}),
      });
    } catch (e) {
      setErr(errorText(e).message);
    }
  };
  if (!queue) return null;
  return (
    <section className="mx-auto max-w-[1200px] px-6 pt-8" data-testid="moderation">
      <h2 className="label-tech text-[10.5px] text-steel">Gallery moderation</h2>
      {queue.length === 0 ? (
        <p className="mt-2 text-[13px] text-steel">Nothing is waiting.</p>
      ) : (
        <ul className="mt-2 space-y-2">
          {queue.map((s) => (
            <li key={s.id} className="border border-line bg-white p-3 text-[13px]">
              <p>
                <b>{s.title}</b> by {s.ownerName} · {s.category.replace(/_/g, " ")} ·{" "}
                <span className="data">{s.sizeMm.join(" × ")} mm</span> · {s.validationStatus}
                {s.allowRemix ? " · remix allowed" : ""}
              </p>
              {s.description && <p className="mt-1 text-steel">{s.description}</p>}
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => void decide(s.id, "publish")}
                  className="label-tech h-7 border border-ok px-3 text-[10px] text-ok hover:bg-ok/10"
                >
                  Publish
                </button>
                <input
                  aria-label={`Reason for rejecting ${s.title}`}
                  placeholder="Reason (needed to reject)"
                  value={reasons[s.id] ?? ""}
                  onChange={(e) => setReasons({ ...reasons, [s.id]: e.target.value })}
                  className="h-7 min-w-[240px] border border-line px-2 text-[12px]"
                />
                <button
                  onClick={() => void decide(s.id, "reject")}
                  className="label-tech h-7 border border-err px-3 text-[10px] text-err hover:bg-err/10"
                >
                  Reject
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="mt-2 text-[12px] text-err">{err}</p>}
    </section>
  );
}

/** Operations dashboard (5.5): live metrics, alerts, workers and grouped errors; operators only. */
export function Ops() {
  return (
    <div className="min-h-screen bg-[#f6f8fa]">
      <header className="border-b border-line bg-white">
        <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-6 px-6">
          <Link to="/app">
            <Wordmark />
          </Link>
          <span className="label-tech text-[10px] text-steel">Operations</span>
        </div>
      </header>
      <Guard>
        <Moderation />
        <Dashboard />
      </Guard>
    </div>
  );
}
