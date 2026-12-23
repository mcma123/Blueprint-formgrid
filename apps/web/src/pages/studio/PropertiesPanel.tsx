import { useState } from "react";
import { AlertTriangle, CheckCircle2, Download, XCircle } from "lucide-react";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { bytes } from "../../lib/format";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import type { RevisionDetail, StoredSpec } from "./types";
import { useDownloader } from "./useDownload";
import { FILE_LABEL } from "./HistoryView";
import {
  GROUP_LABEL,
  OPERATION_LABEL,
  PARAM_LABEL,
  validationLabel,
  validationTone,
} from "./labels";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-b border-[var(--ws-border)] px-4 py-3">
      <h3 className="label-tech mb-2 text-[9.5px] text-[var(--ws-muted)]">{title}</h3>
      {children}
    </section>
  );
}

function Row({ k, v, mono = true }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex justify-between gap-3 py-0.5 text-[12px]">
      <dt className="text-[var(--ws-muted)]">{k}</dt>
      <dd className={cn("text-right", mono && "data")}>{v}</dd>
    </div>
  );
}

const KIND_LABEL = FILE_LABEL;

/** Right panel (§5.3): selection, measured dimensions, parameters, material, validation, files. */
export function PropertiesPanel({
  revision,
  selected,
}: {
  revision: RevisionDetail | null | undefined;
  selected: string | null;
}) {
  const download = useDownloader();
  const [error, setError] = useState<string | null>(null);
  if (revision === undefined)
    return <p className="label-tech p-4 text-[10px] text-[var(--ws-muted)]">Loading…</p>;
  if (revision === null)
    return (
      <p className="p-4 text-[12.5px] text-[var(--ws-muted)]">
        No geometry yet. When the engine finishes a build, measured properties appear here.
      </p>
    );
  const spec = revision.specification?.spec as StoredSpec | undefined;
  const component = spec?.components?.[0];
  const size = revision.measured.bboxMax.map((v, i) => v - (revision.measured.bboxMin[i] ?? 0));
  const findings = revision.validation?.findings ?? [];
  const status = revision.validationStatus;
  const StatusIcon =
    status === "geometry_validated"
      ? CheckCircle2
      : status === "validation_failed"
        ? XCircle
        : AlertTriangle;
  const ins = revision.inspection;
  return (
    <div className="text-[13px]">
      <Section title="Selection">
        <dl>
          <Row k="Object" v={selected ?? "None (click the model)"} mono={false} />
          <Row
            k="Component"
            v={component ? `${component.name ?? component.id} · ${component.type}` : "—"}
            mono={false}
          />
          <Row
            k="Revision"
            v={`#${revision.number} · ${OPERATION_LABEL[revision.operation] ?? revision.operation}${revision.isCurrent ? "" : " · not current"}`}
          />
        </dl>
      </Section>
      <Section title="Dimensions (measured by engine)">
        <dl>
          {["X", "Y", "Z"].map((a, i) => (
            <Row key={a} k={a} v={`${(size[i] ?? 0).toFixed(3)} mm`} />
          ))}
          <Row k="Volume" v={`${revision.measured.volumeMm3.toFixed(3)} mm³`} />
          <Row k="Bodies" v={revision.measured.bodyCount} />
        </dl>
      </Section>
      <Section title="Geometry parameters">
        <dl>
          {revision.parameters.map((p) => (
            <Row key={p.name} k={PARAM_LABEL[p.key] ?? p.key} v={`${+p.valueMm.toFixed(4)} mm`} />
          ))}
        </dl>
      </Section>
      <Section title="Object hierarchy">
        <ul className="data space-y-0.5 text-[11.5px]">
          <li>▾ {spec?.name ?? "Design"}</li>
          <li className="pl-4">
            ▾ {component?.name ?? component?.id ?? "part"} ({component?.type ?? "?"})
          </li>
          {(revision.features?.length
            ? revision.features.map((f) => `${f.name} · ${GROUP_LABEL[f.group] ?? f.group}`)
            : revision.commands
                .filter((c) => !c.command.startsWith("parameters."))
                .map((c) => c.command.replace("solid.", ""))
          ).map((label, i) => (
            <li key={i} className="pl-8 text-[var(--ws-muted)]">
              ├ {label}
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Design constraints">
        {spec?.constraints?.length ? (
          <ul className="data space-y-0.5 text-[11.5px]">
            {spec.constraints.map((c, i) => (
              <li key={i}>{JSON.stringify(c)}</li>
            ))}
          </ul>
        ) : (
          <p className="text-[12px] text-[var(--ws-muted)]">
            None stated. Built-in rules still apply: walls must leave an interior, holes and slots
            must fit the walls and floor.
          </p>
        )}
      </Section>
      <Section title="Material and mass (engine)">
        {ins?.massG !== undefined ? (
          <dl>
            <Row k="Material" v={ins.material ?? "—"} mono={false} />
            <Row k="Density" v={`${ins.densityGPerCm3} g/cm³`} />
            <Row k="Mass" v={`${ins.massG.toFixed(3)} g`} />
          </dl>
        ) : (
          <p className="text-[12px] text-[var(--ws-muted)]">
            No library material specified, so mass is not computed (never estimated). Name a
            material in the chat, e.g. “make it in aluminium”.
          </p>
        )}
      </Section>
      {ins && (
        <Section title="Topology (engine)">
          <dl>
            <Row k="Faces · edges · vertices" v={`${ins.faces} · ${ins.edges} · ${ins.vertices}`} />
            <Row
              k="Face types"
              v={Object.entries(ins.faceTypes)
                .map(([k, n]) => `${n} ${k}`)
                .join(", ")}
            />
            <Row k="Surface area" v={`${ins.areaMm2.toFixed(2)} mm²`} />
            <Row k="Centre of mass" v={ins.centerOfMass.map((c) => +c.toFixed(3)).join(", ")} />
          </dl>
        </Section>
      )}
      <Section title="Validation">
        <p
          className={cn(
            "mb-2 flex items-center gap-1.5 text-[12px] font-semibold",
            validationTone(status),
          )}
        >
          <StatusIcon size={14} />
          {validationLabel(status)}
        </p>
        <ul className="space-y-1">
          {findings.filter((f) => f.severity !== "info").length === 0 && (
            <li className="text-[11.5px] text-[var(--ws-muted)]">
              All {findings.length} checks passed. Details in the Validation mode.
            </li>
          )}
          {findings
            .filter((f) => f.severity !== "info")
            .map((f, i) => (
              <li
                key={i}
                className={cn(
                  "text-[11.5px]",
                  f.severity === "error"
                    ? "text-err"
                    : f.severity === "warning"
                      ? "text-warn"
                      : "text-[var(--ws-muted)]",
                )}
              >
                {f.message}
              </li>
            ))}
        </ul>
        <p className="mt-2 text-[11px] text-[var(--ws-muted)]">
          Measured against the specification. This is not an engineering review or manufacturing
          approval.
        </p>
      </Section>
      <Section title="Files of this revision">
        <ul className="space-y-2">
          {revision.artifacts.map((a) => (
            <li key={a._id} className="flex items-start gap-2">
              <button
                aria-label={`Download ${KIND_LABEL[a.kind] ?? a.kind}`}
                onClick={() =>
                  download(a._id as Id<"artifacts">).catch((e: unknown) =>
                    setError(errorText(e).message),
                  )
                }
                className="mt-0.5 rounded border border-[var(--ws-border)] p-1 hover:border-[var(--ws-accent)]"
              >
                <Download size={13} />
              </button>
              <div className="min-w-0">
                <p className="text-[12px]">
                  {KIND_LABEL[a.kind] ?? a.kind} · {bytes(a.bytes)}
                </p>
                <p className="data truncate text-[10px] text-[var(--ws-muted)]" title={a.sha256}>
                  sha256 {a.sha256.slice(0, 16)}… · SolidCraft {a.engineVersion}
                </p>
              </div>
            </li>
          ))}
        </ul>
        {error && (
          <p role="alert" className="mt-2 text-[11px] text-err">
            {error}
          </p>
        )}
      </Section>
    </div>
  );
}
