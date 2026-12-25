import type { StoredSpec } from "./types";

/** Design requirements (user) and assumptions (agent), kept visibly apart (§10). */
export function BriefPanel({
  spec,
  source,
}: {
  spec: StoredSpec | null | undefined;
  source?: string | undefined;
}) {
  if (!spec)
    return <p className="p-4 text-[12.5px] text-[var(--ws-muted)]">No specification yet.</p>;
  return (
    <div className="space-y-5 p-4 text-[13px]">
      <div>
        <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">Specification</p>
        <p className="mt-1 font-semibold">{spec.name}</p>
        <p className="data text-[11px] text-[var(--ws-muted)]">
          units {spec.units} · source {source ?? "?"}
        </p>
      </div>
      <div>
        <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">Requirements (from you)</p>
        {spec.requirements?.length ? (
          <ul className="mt-1 list-disc space-y-1 pl-4">
            {spec.requirements.map((r, i) => (
              <li key={typeof r === "string" ? i : r.id}>{typeof r === "string" ? r : r.text}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12px] text-[var(--ws-muted)]">None recorded.</p>
        )}
      </div>
      <div>
        <p className="label-tech text-[9.5px] text-warn">Assumptions (by the agent)</p>
        {spec.assumptions?.length ? (
          <ul className="mt-1 list-disc space-y-1 pl-4 text-[var(--ws-muted)]">
            {spec.assumptions.map((a, i) => (
              <li key={typeof a === "string" ? i : a.id}>{typeof a === "string" ? a : a.text}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-[12px] text-[var(--ws-muted)]">None.</p>
        )}
      </div>
      {spec.unresolvedQuestions && spec.unresolvedQuestions.length > 0 && (
        <div>
          <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">Open questions</p>
          <ul className="mt-1 list-disc pl-4">
            {spec.unresolvedQuestions.map((q, i) => (
              <li key={q.id ?? i}>{q.question}</li>
            ))}
          </ul>
        </div>
      )}
      <button
        onClick={() => {
          const url = URL.createObjectURL(
            new Blob([JSON.stringify(spec, null, 2)], { type: "application/json" }),
          );
          const link = document.createElement("a");
          link.href = url;
          link.download = `${(spec.name ?? "specification").replace(/[^A-Za-z0-9_-]+/g, "_")}.spec.json`;
          link.click();
          URL.revokeObjectURL(url);
        }}
        className="label-tech border border-[var(--ws-border)] px-2 py-1 text-[9.5px] hover:border-[var(--ws-accent)]"
      >
        Download JSON specification
      </button>
      <details>
        <summary className="label-tech cursor-pointer text-[9.5px] text-[var(--ws-muted)]">
          Raw specification JSON
        </summary>
        <pre className="data mt-2 max-h-80 overflow-auto border border-[var(--ws-border)] bg-[var(--ws-panel)] p-2 text-[10.5px]">
          {JSON.stringify(spec, null, 2)}
        </pre>
      </details>
    </div>
  );
}
