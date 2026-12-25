import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import { useNavigate } from "react-router";
import { Download } from "lucide-react";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { bytes, relativeTime } from "../../lib/format";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import {
  ChangeTable,
  OPERATION_LABEL,
  PARAM_LABEL,
  validationLabel,
  validationTone,
} from "./labels";
import type { RevisionSummary } from "./types";
import { useDownloader } from "./useDownload";

export const FILE_LABEL: Record<string, string> = {
  native: "Native design (.sc)",
  step: "STEP (B-rep)",
  glb: "GLB mesh (viewer)",
  stl: "STL mesh",
  iges: "IGES (B-rep)",
  obj: "OBJ mesh",
  "3mf": "3MF (3D printing)",
  drawing_svg: "Drawing SVG",
  drawing_svg_blueprint: "Drawing SVG (blueprint paper)",
  drawing_pdf: "Drawing PDF",
  drawing_dxf: "Drawing DXF",
  ifc: "IFC4 building model",
  plan_svg: "Floor plan (SVG)",
  elevations_svg: "Elevations (SVG)",
  section_svg: "Section A–A (SVG)",
};

const size = (r: { measured: { bboxMin: number[]; bboxMax: number[] } }) =>
  r.measured.bboxMax.map((v, i) => +(v - (r.measured.bboxMin[i] ?? 0)).toFixed(2)).join(" × ");

/** History mode (§5.8): every revision, what changed, restore, duplicate, compare. */
export function HistoryView({
  projectId,
  revisions,
  currentRevisionId,
  viewedId,
  onView,
}: {
  projectId: Id<"projects">;
  revisions: RevisionSummary[] | undefined;
  currentRevisionId: Id<"designRevisions"> | undefined;
  viewedId: Id<"designRevisions"> | undefined;
  onView: (id: Id<"designRevisions">) => void;
}) {
  const [selected, setSelected] = useState<Id<"designRevisions"> | null>(null);
  const [compareWith, setCompareWith] = useState<Id<"designRevisions"> | null>(null);
  const focus = selected ?? viewedId ?? currentRevisionId ?? null;
  if (!revisions?.length)
    return <p className="p-6 text-[13px] text-[var(--ws-muted)]">No revisions yet.</p>;

  return (
    <div className="grid h-full min-h-0 grid-cols-1 overflow-hidden lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
      <div className="min-h-0 overflow-y-auto border-r border-[var(--ws-border)]">
        <h2 className="label-tech border-b border-[var(--ws-border)] px-4 py-2.5 text-[10px]">
          Revisions · {revisions.length}
        </h2>
        <ul>
          {revisions.map((r) => (
            <li key={r._id}>
              <button
                onClick={() => setSelected(r._id)}
                aria-current={focus === r._id}
                className={cn(
                  "w-full border-b border-[var(--ws-border)] px-4 py-2.5 text-left hover:bg-[var(--ws-raised)]",
                  focus === r._id && "bg-[var(--ws-raised)]",
                )}
              >
                <div className="flex items-center gap-3 text-[12px]">
                  <span className="data w-9">#{r.number}</span>
                  <span className="w-28">{OPERATION_LABEL[r.operation] ?? r.operation}</span>
                  <span className={cn("label-tech text-[9px]", validationTone(r.validationStatus))}>
                    {validationLabel(r.validationStatus)}
                  </span>
                  {r._id === currentRevisionId && (
                    <span className="label-tech text-[9px] text-[var(--ws-accent)]">current</span>
                  )}
                  <span className="data ml-auto text-[10.5px] text-[var(--ws-muted)]">
                    {relativeTime(r.createdAt)}
                  </span>
                </div>
                <p className="data mt-0.5 pl-12 text-[10.5px] text-[var(--ws-muted)]">
                  {size(r)} mm
                  {r.massG !== undefined ? ` · ${r.massG.toFixed(1)} g` : ""}
                  {r.change?.changes.length
                    ? ` · ${r.change.changes.map((c) => PARAM_LABEL[c.key] ?? c.key).join(", ")}`
                    : ""}
                </p>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="min-h-0 overflow-y-auto">
        {focus && (
          <RevisionDetailPane
            key={focus}
            projectId={projectId}
            revisionId={focus}
            revisions={revisions}
            compareWith={compareWith}
            onCompare={setCompareWith}
            onView={onView}
          />
        )}
      </div>
    </div>
  );
}

function RevisionDetailPane({
  revisionId,
  revisions,
  compareWith,
  onCompare,
  onView,
}: {
  projectId: Id<"projects">;
  revisionId: Id<"designRevisions">;
  revisions: RevisionSummary[];
  compareWith: Id<"designRevisions"> | null;
  onCompare: (id: Id<"designRevisions"> | null) => void;
  onView: (id: Id<"designRevisions">) => void;
}) {
  const rev = useQuery(api.revisions.get, { revisionId });
  const restore = useMutation(api.revisions.restore);
  const duplicate = useMutation(api.revisions.duplicateToProject);
  const download = useDownloader();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const other = compareWith && compareWith !== revisionId ? compareWith : null;
  const cmp = useQuery(api.revisions.compare, other ? { a: other, b: revisionId } : "skip");
  if (!rev) return <p className="label-tech p-4 text-[10px] text-[var(--ws-muted)]">Loading…</p>;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5 p-4 text-[12.5px]">
      <header>
        <h2 className="text-[15px] font-semibold">
          Revision {rev.number} · {OPERATION_LABEL[rev.operation] ?? rev.operation}
        </h2>
        <p className="mt-0.5 text-[12px] text-[var(--ws-muted)]">
          {rev.parentNumber ? `From revision ${rev.parentNumber}. ` : "First revision. "}
          {rev.restoredFromNumber ? `Restores revision ${rev.restoredFromNumber}. ` : ""}
          {new Date(rev.createdAt).toLocaleString()} · SolidCraft {rev.engineVersion} ·{" "}
          <span className={validationTone(rev.validationStatus)}>
            {validationLabel(rev.validationStatus)}
          </span>
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            onClick={() => onView(rev._id)}
            className="label-tech border border-[var(--ws-border)] px-3 py-1.5 text-[9.5px] hover:border-[var(--ws-accent)]"
          >
            View in workspace
          </button>
          <button
            disabled={busy || rev.isCurrent || rev.validationStatus === "validation_failed"}
            onClick={() =>
              void run(async () => {
                const r = await restore({ revisionId: rev._id });
                setNotice(`Restored as revision ${r.number}.`);
              })
            }
            title={
              rev.isCurrent
                ? "Already the current revision"
                : rev.validationStatus === "validation_failed"
                  ? "A revision that failed validation cannot be restored"
                  : "Make a new revision with this revision's state"
            }
            className="label-tech border border-[var(--ws-border)] px-3 py-1.5 text-[9.5px] hover:border-[var(--ws-accent)] disabled:opacity-40"
          >
            Restore
          </button>
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const id = await duplicate({ revisionId: rev._id });
                void navigate(`/app/p/${id}`);
              })
            }
            className="label-tech border border-[var(--ws-border)] px-3 py-1.5 text-[9.5px] hover:border-[var(--ws-accent)] disabled:opacity-40"
          >
            Duplicate to new project
          </button>
          <label className="label-tech flex items-center gap-1.5 text-[9.5px] text-[var(--ws-muted)]">
            Compare with
            <select
              value={other ?? ""}
              onChange={(e) => onCompare((e.target.value || null) as Id<"designRevisions"> | null)}
              className="border border-[var(--ws-border)] bg-[var(--ws-raised)] px-1.5 py-1 text-[9.5px] text-[var(--ws-text)]"
            >
              <option value="">—</option>
              {revisions
                .filter((r) => r._id !== rev._id)
                .map((r) => (
                  <option key={r._id} value={r._id}>
                    #{r.number}
                  </option>
                ))}
            </select>
          </label>
        </div>
        {error && (
          <p role="alert" className="mt-2 text-[11.5px] text-err">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mt-2 text-[11.5px] text-ok">
            {notice}
          </p>
        )}
      </header>

      {cmp && (
        <section>
          <h3 className="label-tech mb-2 text-[9.5px] text-[var(--ws-muted)]">
            Revision {cmp.a.number} → {cmp.b.number}
          </h3>
          <table className="data w-full text-left text-[11.5px]">
            <thead className="label-tech text-[9px] text-[var(--ws-muted)]">
              <tr>
                <th className="py-1 font-semibold">Parameter</th>
                <th className="text-right font-semibold">#{cmp.a.number}</th>
                <th className="text-right font-semibold">#{cmp.b.number}</th>
              </tr>
            </thead>
            <tbody>
              {cmp.parameters.map((p) => (
                <tr
                  key={p.key}
                  className={cn(
                    "border-t border-[var(--ws-border)]",
                    p.changed && "text-[var(--ws-accent)]",
                  )}
                >
                  <td className="py-1 font-[family-name:var(--font-sans)]">
                    {PARAM_LABEL[p.key] ?? p.key}
                  </td>
                  <td className="text-right">{p.a ?? "—"}</td>
                  <td className="text-right">{p.b ?? "—"}</td>
                </tr>
              ))}
              <tr className="border-t border-[var(--ws-border)]">
                <td className="py-1 font-[family-name:var(--font-sans)]">Measured size</td>
                <td className="text-right">
                  {cmp.measured.sizeA.map((v) => +v.toFixed(3)).join(" × ")}
                </td>
                <td className="text-right">
                  {cmp.measured.sizeB.map((v) => +v.toFixed(3)).join(" × ")}
                </td>
              </tr>
              <tr className="border-t border-[var(--ws-border)]">
                <td className="py-1 font-[family-name:var(--font-sans)]">Volume (mm³)</td>
                <td className="text-right">{cmp.measured.volumeA.toFixed(3)}</td>
                <td className="text-right">{cmp.measured.volumeB.toFixed(3)}</td>
              </tr>
              <tr className="border-t border-[var(--ws-border)]">
                <td className="py-1 font-[family-name:var(--font-sans)]">Validation</td>
                <td className={cn("text-right", validationTone(cmp.validation.a))}>
                  {validationLabel(cmp.validation.a)}
                </td>
                <td className={cn("text-right", validationTone(cmp.validation.b))}>
                  {validationLabel(cmp.validation.b)}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
      )}

      {rev.change && (
        <section>
          <h3 className="label-tech mb-2 text-[9.5px] text-[var(--ws-muted)]">What changed</h3>
          <ChangeTable change={rev.change} />
        </section>
      )}

      <section>
        <h3 className="label-tech mb-2 text-[9.5px] text-[var(--ws-muted)]">
          Origin and operations
        </h3>
        <p className="mb-2 text-[12px]">
          {rev.origin === "agent"
            ? "Proposed by the design agent, applied by you:"
            : rev.origin === "restore"
              ? "Restore of an earlier revision (no engine operations)."
              : "Entered in the parameter form (no AI)."}
        </p>
        {rev.agentSummary && (
          <blockquote className="mb-2 border-l-2 border-[var(--ws-accent)] pl-3 text-[12px] text-[var(--ws-muted)]">
            {rev.agentSummary}
          </blockquote>
        )}
        <p className="mb-1 text-[11.5px] text-[var(--ws-muted)]">
          Engine operations run for this revision. The model never writes these; the deterministic
          translator derives them from the validated specification.
        </p>
        <ol className="data space-y-0.5 text-[10.5px]">
          {(rev.operations ?? rev.commands).map((c, i) => (
            <li key={i} className="truncate" title={JSON.stringify(c.params)}>
              <span className="text-[var(--ws-muted)]">{String(i + 1).padStart(2, "0")}</span>{" "}
              <span className="text-[var(--ws-accent)]">{c.command}</span>{" "}
              {JSON.stringify(c.params)}
            </li>
          ))}
        </ol>
        <details className="mt-2">
          <summary className="label-tech cursor-pointer text-[9px] text-[var(--ws-muted)]">
            Full recipe ({rev.commands.length} commands, replays this revision from empty)
          </summary>
          <ol className="data mt-1 space-y-0.5 text-[10.5px] text-[var(--ws-muted)]">
            {rev.commands.map((c, i) => (
              <li key={i} className="truncate" title={JSON.stringify(c.params)}>
                {String(i + 1).padStart(2, "0")} {c.command} {JSON.stringify(c.params)}
              </li>
            ))}
          </ol>
        </details>
      </section>

      <section>
        <h3 className="label-tech mb-2 text-[9.5px] text-[var(--ws-muted)]">
          Exports of revision {rev.number}
        </h3>
        <table className="w-full text-left text-[11.5px]">
          <tbody>
            {rev.artifacts.map((a) => (
              <tr key={a._id} className="border-t border-[var(--ws-border)]">
                <td className="py-1.5 pr-2">
                  <button
                    aria-label={`Download ${FILE_LABEL[a.kind] ?? a.kind} of revision ${rev.number}`}
                    onClick={() =>
                      download(a._id as Id<"artifacts">).catch((e: unknown) =>
                        setError(errorText(e).message),
                      )
                    }
                    className="border border-[var(--ws-border)] p-1 hover:border-[var(--ws-accent)]"
                  >
                    <Download size={12} />
                  </button>
                </td>
                <td className="pr-2">{FILE_LABEL[a.kind] ?? a.kind}</td>
                <td className="data pr-2 text-[var(--ws-muted)]">{bytes(a.bytes)}</td>
                <td className="data truncate text-[10px] text-[var(--ws-muted)]" title={a.sha256}>
                  sha256 {a.sha256.slice(0, 12)}…
                </td>
                <td
                  className={cn("label-tech pl-2 text-[8.5px]", validationTone(a.validationStatus))}
                >
                  {validationLabel(a.validationStatus)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </div>
  );
}
