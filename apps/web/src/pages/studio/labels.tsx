import { cn } from "../../lib/cn";

/**
 * Validation states (§13). "Professionally reviewed" exists only with genuine review records,
 * which arrive with review workflows in Phase 5; nothing here can set it.
 */
export const VALIDATION_STATES = [
  { id: "draft", label: "Draft" },
  { id: "geometry_validated", label: "Geometry validated" },
  { id: "validation_failed", label: "Validation failed" },
  { id: "requires_engineering_review", label: "Requires engineering review" },
  { id: "professionally_reviewed", label: "Professionally reviewed" },
] as const;

export function validationLabel(status: string | undefined): string {
  return VALIDATION_STATES.find((s) => s.id === status)?.label ?? "Draft";
}

export function validationTone(status: string | undefined): string {
  return status === "geometry_validated"
    ? "text-ok"
    : status === "validation_failed"
      ? "text-err"
      : status === "requires_engineering_review"
        ? "text-warn"
        : "text-[var(--ws-muted)]";
}

export const PARAM_LABEL: Record<string, string> = {
  length: "Length (X)",
  width: "Width (Y)",
  height: "Height (Z)",
  thickness: "Thickness",
  diameter: "Diameter",
  wallThickness: "Wall thickness",
  holeDiameter: "Hole Ø",
  holeSpacingX: "Hole spacing X",
  holeSpacingY: "Hole spacing Y",
  ventSlotCount: "Vent slots per side",
  ventSlotWidth: "Slot width",
  ventSlotHeight: "Slot height",
};

export const GROUP_LABEL: Record<string, string> = {
  body: "Body",
  shell: "Shell",
  holes: "Mounting holes",
  vents: "Ventilation slots",
};

export const OPERATION_LABEL: Record<string, string> = {
  create: "Built",
  modify: "Modified in place",
  rebuild: "Rebuilt",
  restore: "Restored",
};

const fmt = (key: string, n: number | undefined | null) =>
  n === undefined || n === null ? "—" : key === "ventSlotCount" ? String(n) : `${+n.toFixed(4)} mm`;

export interface ChangeLike {
  typeChanged: boolean;
  fromType: string;
  toType: string;
  changes: { key: string; group: string; from?: number; to?: number }[];
  addedGroups: string[];
  removedGroups: string[];
  materialChanged: boolean;
}

/** A parameter-level change, as computed by the backend (never by the model). */
export function ChangeTable({ change, className }: { change: ChangeLike; className?: string }) {
  return (
    <div className={cn("text-[12px]", className)}>
      {change.typeChanged && (
        <p className="mb-1.5 text-warn">
          Part type changes from {change.fromType} to {change.toType}: this is a rebuild, not an
          in-place modification.
        </p>
      )}
      {(change.addedGroups.length > 0 || change.removedGroups.length > 0) && (
        <p className="mb-1.5 text-[var(--ws-muted)]">
          {change.addedGroups.map((g) => `+ adds ${GROUP_LABEL[g] ?? g}`).join(" · ")}
          {change.addedGroups.length && change.removedGroups.length ? " · " : ""}
          {change.removedGroups.map((g) => `− removes ${GROUP_LABEL[g] ?? g}`).join(" · ")}
        </p>
      )}
      {change.changes.length > 0 ? (
        <table className="data w-full text-left">
          <tbody>
            {change.changes.map((c) => (
              <tr key={c.key} className="border-t border-[var(--ws-border)]">
                <td className="py-1 pr-2 font-[family-name:var(--font-sans)] text-[var(--ws-muted)]">
                  {PARAM_LABEL[c.key] ?? c.key}
                </td>
                <td className="py-1 pr-2 text-right line-through opacity-60">
                  {fmt(c.key, c.from)}
                </td>
                <td className="py-1 pr-1 text-center text-[var(--ws-muted)]">→</td>
                <td className="py-1 text-right text-[var(--ws-accent)]">{fmt(c.key, c.to)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        !change.typeChanged && <p className="text-[var(--ws-muted)]">No dimension changes.</p>
      )}
      {change.materialChanged && <p className="mt-1.5 text-[var(--ws-muted)]">Material changes.</p>}
    </div>
  );
}
