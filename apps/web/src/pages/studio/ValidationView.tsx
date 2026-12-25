import { useState } from "react";
import { useAction } from "convex/react";
import { Sparkles } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import { VALIDATION_STATES, validationLabel, validationTone } from "./labels";
import type { RevisionDetail } from "./types";

const AREAS: { title: string; match: (check: string) => boolean }[] = [
  {
    title: "Geometry and topology",
    match: (c) =>
      /^(dimension[XYZ]|volume|bodyCount|closedSolid|holePositions|featureErrors|requiredObjects)$/.test(
        c,
      ),
  },
  { title: "Units and parameters", match: (c) => c === "units" },
  { title: "IFC model", match: (c) => c === "ifcSchema" },
  {
    title: "Rooms and floor areas",
    match: (c) => c.startsWith("area.") || c === "overlappingRooms",
  },
  { title: "Openings and stairs", match: (c) => c === "openingsInHostWalls" || c === "stairs" },
  {
    title: "Constraints and design boundary",
    match: (c) =>
      c.startsWith("constraint.") || c === "designBoundary" || c === "componentInterference",
  },
  { title: "Exports", match: (c) => c.startsWith("export.") },
  { title: "Drawing", match: (c) => c.startsWith("drawing") },
  { title: "Material and mass", match: (c) => c === "material" || c === "materials" },
];

/** Validation mode (§13): deterministic results; the agent may only explain them. */
export function ValidationView({ revision }: { revision: RevisionDetail | null | undefined }) {
  const explain = useAction(api.validation.explain);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (revision === undefined)
    return <p className="label-tech p-6 text-[10px] text-[var(--ws-muted)]">Loading…</p>;
  if (!revision?.validation)
    return <p className="p-6 text-[13px] text-[var(--ws-muted)]">No validation report yet.</p>;
  const v = revision.validation;
  const status = v.result;
  const used = new Set<number>();
  const groups = AREAS.map((a) => ({
    title: a.title,
    rows: v.findings
      .map((f, i) => ({ f, i }))
      .filter(({ f, i }) => !used.has(i) && a.match(f.check) && used.add(i)),
  }));
  const rest = v.findings.map((f, i) => ({ f, i })).filter(({ i }) => !used.has(i));
  if (rest.length) groups.push({ title: "Other", rows: rest });
  const needsExplaining = v.findings.some((f) => f.severity !== "info");

  return (
    <div className="h-full overflow-y-auto p-6">
      <h2 className="label-tech text-[11px]">Validation · revision {revision.number}</h2>
      <ol className="mt-3 flex flex-wrap gap-1.5" aria-label="Validation states">
        {VALIDATION_STATES.map((s) => (
          <li
            key={s.id}
            aria-current={s.id === status}
            title={
              s.id === "professionally_reviewed"
                ? "Only with genuine professional review records (review workflows arrive in Phase 5). Never set by geometry checks."
                : undefined
            }
            className={cn(
              "label-tech border px-2 py-1 text-[9px]",
              s.id === status
                ? cn("border-current", validationTone(status))
                : "border-[var(--ws-border)] text-[var(--ws-muted)] opacity-60",
              s.id === "professionally_reviewed" && "line-through",
            )}
          >
            {s.label}
          </li>
        ))}
      </ol>
      <p className={cn("mt-3 text-[22px] font-bold", validationTone(status))}>
        {validationLabel(status)}
      </p>
      <p className="mt-1 max-w-3xl text-[12.5px] text-[var(--ws-muted)]">
        {v.findings.length} deterministic checks on what the engine measured and wrote, run{" "}
        {new Date(v.executedAt).toLocaleString()}. Passing them means the geometry matches the
        specification; it is not a structural, manufacturing or professional review.
      </p>

      <div className="mt-5 space-y-5">
        {groups
          .filter((g) => g.rows.length)
          .map((g) => (
            <section key={g.title}>
              <h3 className="label-tech mb-1.5 text-[9.5px] text-[var(--ws-muted)]">{g.title}</h3>
              <table className="data w-full text-left text-[12px]">
                <tbody>
                  {g.rows.map(({ f, i }) => (
                    <tr key={i} className="border-b border-[var(--ws-border)] align-top">
                      <td className="w-44 py-1.5 pr-4">{f.check}</td>
                      <td
                        className={cn(
                          "w-16 pr-4",
                          f.severity === "error"
                            ? "text-err"
                            : f.severity === "warning"
                              ? "text-warn"
                              : "text-ok",
                        )}
                      >
                        {f.severity === "info" ? "pass" : f.severity}
                      </td>
                      <td className="pr-4 font-[family-name:var(--font-sans)] text-[var(--ws-muted)]">
                        {f.message}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
      </div>

      <section className="mt-6 max-w-3xl border border-[var(--ws-border)] p-4">
        <div className="flex items-center gap-3">
          <h3 className="label-tech text-[9.5px]">Validation agent</h3>
          <button
            disabled={busy || !needsExplaining}
            onClick={() => {
              setBusy(true);
              setError(null);
              explain({ revisionId: revision._id as Id<"designRevisions"> })
                .then((r) => {
                  if (!r.ok) setError(`[${r.code}] ${r.message}`);
                })
                .catch((e: unknown) => setError(errorText(e).message))
                .finally(() => setBusy(false));
            }}
            className="label-tech ml-auto flex items-center gap-1.5 border border-[var(--ws-border)] px-3 py-1.5 text-[9.5px] hover:border-[var(--ws-accent)] disabled:opacity-40"
          >
            <Sparkles size={12} /> {busy ? "Asking…" : "Explain and propose fixes"}
          </button>
        </div>
        {!needsExplaining && (
          <p className="mt-2 text-[12px] text-[var(--ws-muted)]">
            Every check passed: there is nothing to explain.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-[12px] text-err">
            {error}
          </p>
        )}
        {v.explanation && (
          <div className="mt-3 text-[12.5px]">
            <p className="label-tech mb-1 text-[9px] text-warn">
              Advisory · written by {v.explanation.model} · does not change the result above
            </p>
            <p>{v.explanation.summary}</p>
            <ul className="mt-2 space-y-2">
              {v.explanation.items.map((it, i) => (
                <li key={i} className="border-l-2 border-[var(--ws-border)] pl-3">
                  <p className="data text-[11px] text-[var(--ws-muted)]">{it.check}</p>
                  <p>{it.explanation}</p>
                  <p className="text-[var(--ws-accent)]">Proposed fix: {it.proposedFix}</p>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-[11.5px] text-[var(--ws-muted)]">
              To apply a fix, describe it in the chat or edit the values in Parameters; it is then
              built and checked again like any change.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
