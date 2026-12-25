import { changeImpact } from "@formgrid/design-schema";
import type { RevisionDetail } from "./types";
import { cn } from "../../lib/cn";

/**
 * Assembly mode (§5.6, Phase 4): the parts of THIS revision as the engine measured them where
 * they are placed, and the engine's interference result. Isolating a part shows it alone in 3D.
 */
export function AssemblyView({
  revision,
  onIsolate,
}: {
  revision: RevisionDetail | null | undefined;
  onIsolate: (bodyName: string) => void;
}) {
  if (!revision?.assembly)
    return (
      <p className="p-6 text-[13px] text-[var(--ws-muted)]">This revision is not an assembly.</p>
    );
  const a = revision.assembly;
  const clash = revision.validation?.findings.find((f) => f.check === "componentInterference");
  const f3 = (v: number[]) => v.map((x) => +x.toFixed(2)).join(", ");
  // Change impact (4.7.1) from the specification's relationships.
  const spec = (revision.specification?.spec ?? {}) as {
    components?: { id: string }[];
    relationships?: { type: string; source: string; target: string }[];
  };
  const affects = (id: string) =>
    changeImpact({ components: spec.components ?? [], relationships: spec.relationships ?? [] }, [
      id,
    ]).map((x) => a.parts.find((p) => p.id === x.id)?.name ?? x.id);
  return (
    <div className="h-full overflow-auto p-4 text-[12.5px]">
      <h2 className="label-tech text-[11px]">
        Assembly · revision {revision.number} · {a.parts.length} parts
      </h2>
      <p
        className={cn(
          "mt-2",
          clash?.severity === "error"
            ? "text-err"
            : clash?.severity === "warning"
              ? "text-warn"
              : "text-ok",
        )}
        role="status"
      >
        {clash?.message ?? `${a.interferences.length} interference(s)`}
      </p>
      <table className="mt-3 w-full">
        <thead>
          <tr className="label-tech border-b border-[var(--ws-border)] text-left text-[9.5px] text-[var(--ws-muted)]">
            <th className="py-1.5 pr-3 font-normal">Part</th>
            <th className="pr-3 font-normal">Qty</th>
            <th className="pr-3 font-normal">Placed box (mm, measured)</th>
            <th className="pr-3 font-normal">Volume</th>
            <th className="pr-3 font-normal">Material · mass</th>
            <th className="pr-3 font-normal">Changing it affects</th>
            <th className="font-normal" />
          </tr>
        </thead>
        <tbody>
          {a.parts.map((p) => {
            const check = revision.validation?.findings.find((f) => f.check === `part.${p.id}`);
            return (
              <tr key={p.id} className="border-b border-[var(--ws-border)]">
                <td className="py-1.5 pr-3 font-semibold">
                  <span
                    className={cn("mr-1.5", check?.severity === "error" ? "text-err" : "text-ok")}
                    aria-hidden
                  >
                    ●
                  </span>
                  {p.name}
                </td>
                <td className="data pr-3">{p.quantity}</td>
                <td className="data pr-3 text-[11px]">
                  [{f3(p.bboxMin)}] … [{f3(p.bboxMax)}]
                </td>
                <td className="data pr-3">{(p.volumeMm3 / 1000).toFixed(3)} cm³</td>
                <td className="data pr-3">
                  {p.material ?? "—"}
                  {p.massG !== undefined ? ` · ${p.massG.toFixed(1)} g` : ""}
                </td>
                <td className="pr-3 text-[11.5px] text-[var(--ws-muted)]">
                  {affects(p.id).join(", ") || "nothing else"}
                </td>
                <td>
                  <button
                    onClick={() => onIsolate(p.bodyName)}
                    className="label-tech border border-[var(--ws-border)] px-2 py-0.5 text-[9px] hover:border-[var(--ws-accent)]"
                  >
                    Isolate in 3D
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {(a.joints?.length ?? 0) > 0 && (
        <div className="mt-3">
          <p className="label-tech text-[9.5px] text-[var(--ws-muted)]">
            Joints (engine, made where the parts are)
          </p>
          <ul className="mt-1 space-y-0.5 text-[12px]">
            {a.joints!.map((j) => (
              <li key={j.id} className={j.dof === j.expectedDof ? "" : "text-err"}>
                <span className="data">{j.id}</span> · {j.type} ·{" "}
                {a.parts.find((p) => p.id === j.a)?.name ?? j.a} ↔{" "}
                {a.parts.find((p) => p.id === j.b)?.name ?? j.b} · {j.dof ?? "?"} degree(s) of
                freedom
              </li>
            ))}
          </ul>
        </div>
      )}
      {a.interferences.length > 0 && (
        <ul className="mt-3 space-y-0.5 text-[12px] text-err">
          {a.interferences.map((x, i) => (
            <li key={i}>
              {x.a} ↔ {x.b}: {x.volumeMm3.toFixed(3)} mm³ overlap
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[11.5px] text-[var(--ws-muted)]">
        Each part is built in its own engine component and measured where it is placed; the engine
        checks every pair of bodies for overlap. Touching faces are allowed. Motion studies are not
        run yet.
      </p>
    </div>
  );
}
