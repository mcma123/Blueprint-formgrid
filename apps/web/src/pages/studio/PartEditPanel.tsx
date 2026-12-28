import { useEffect, useState } from "react";
import { RotateCw } from "lucide-react";
import type { ComponentEdit } from "@formgrid/design-schema";
import type { CadPoint } from "../../components/viewer/ModelViewer";
import { PARAM_LABEL, type EditTarget } from "./canvasModel";

/**
 * Typed editing of the selected part on the canvas (Phase 8): every value of the part, its
 * quantity, and in assemblies its position and quarter-turn rotation. Values are proposals;
 * nothing changes in the model until the edits are applied and the engine rebuilds.
 */
export function PartEditPanel({
  target,
  pending,
  onEdit,
}: {
  target: EditTarget | null;
  /** The pending values of the same part (mm / counts), quantity and placement. */
  pending: {
    values: Record<string, number>;
    quantity: number;
    position?: CadPoint;
    rotation?: { axis: "X" | "Y" | "Z"; angleDeg: 0 | 90 | 180 | 270 };
  } | null;
  onEdit: (e: ComponentEdit) => void;
}) {
  if (!target || !pending)
    return (
      <div
        data-testid="part-edit-panel"
        className="w-60 border border-[var(--ws-border)] bg-[var(--ws-panel)] p-2.5 text-[11.5px] text-[var(--ws-muted)]"
      >
        Edit mode: click a part to show its handles and values.
      </div>
    );
  const id = target.componentId;
  const rot = pending.rotation ?? { axis: "Z" as const, angleDeg: 0 as const };
  return (
    <div
      data-testid="part-edit-panel"
      className="w-64 space-y-2 border border-[var(--ws-border)] bg-[var(--ws-panel)] p-2.5 text-[11.5px]"
    >
      <p className="label-tech text-[9.5px] text-[var(--ws-accent)]">
        Editing {target.name} · {target.type}
      </p>
      {target.handlesOff && (
        <p className="text-[10.5px] text-[var(--ws-muted)]">Handles off: {target.handlesOff}.</p>
      )}
      <div className="grid grid-cols-[1fr_auto] items-center gap-x-2 gap-y-1">
        {Object.keys(target.values).map((k) => (
          <ValueRow
            key={k}
            label={PARAM_LABEL[k] ?? k}
            testId={`edit-${k}`}
            value={pending.values[k] ?? target.values[k]!}
            changed={Math.abs((pending.values[k] ?? 0) - target.values[k]!) > 1e-9}
            unit={k === "ventSlotCount" ? "" : "mm"}
            integer={k === "ventSlotCount"}
            onCommit={(v) =>
              onEdit({
                componentId: id,
                op: "param",
                key: k,
                value: v,
                ...(k === "ventSlotCount" ? {} : { unit: "mm" as const }),
              })
            }
          />
        ))}
        {pending.position && (
          <ValueRow
            label="Quantity"
            testId="edit-quantity"
            value={pending.quantity}
            changed={pending.quantity !== target.quantity}
            unit="pcs"
            integer
            onCommit={(v) => onEdit({ componentId: id, op: "quantity", quantity: v })}
          />
        )}
        {pending.position &&
          (["X", "Y", "Z"] as const).map((ax, i) => (
            <ValueRow
              key={ax}
              label={`Position ${ax}`}
              testId={`edit-pos-${ax.toLowerCase()}`}
              value={pending.position![i]!}
              changed={Math.abs(pending.position![i]! - (target.position?.[i] ?? 0)) > 1e-9}
              unit="mm"
              allowNegative
              onCommit={(v) => {
                const p = [...pending.position!] as CadPoint;
                p[i] = v;
                onEdit({ componentId: id, op: "placement", position: p, unit: "mm" });
              }}
            />
          ))}
      </div>
      {pending.position && (
        <div className="flex flex-wrap items-center gap-1">
          <span className="label-tech text-[9px] text-[var(--ws-muted)]">
            Rotation {rot.angleDeg}° about {rot.axis}
          </span>
          {(["X", "Y", "Z"] as const).map((ax) => (
            <button
              key={ax}
              title={`Turn 90° about ${ax}`}
              onClick={() => {
                const angleDeg = (((rot.axis === ax ? rot.angleDeg : 0) + 90) % 360) as
                  0 | 90 | 180 | 270;
                onEdit({
                  componentId: id,
                  op: "placement",
                  rotation: angleDeg === 0 ? null : { axis: ax, angleDeg },
                });
              }}
              className="label-tech flex items-center gap-0.5 border border-[var(--ws-border)] px-1.5 py-0.5 text-[9px] hover:border-[var(--ws-accent)]"
            >
              <RotateCw size={10} aria-hidden /> {ax}
            </button>
          ))}
        </div>
      )}
      <p className="text-[10px] text-[var(--ws-muted)]">
        Drag the dots to resize{pending.position ? ", the arrows to move" : ""}. Changes are a
        preview until applied; the engine then rebuilds and re-checks the part.
      </p>
    </div>
  );
}

function ValueRow({
  label,
  testId,
  value,
  changed,
  unit,
  integer,
  allowNegative,
  onCommit,
}: {
  label: string;
  testId: string;
  value: number;
  changed: boolean;
  unit: string;
  integer?: boolean;
  allowNegative?: boolean;
  onCommit: (v: number) => void;
}) {
  const shown = String(+value.toFixed(3));
  const [text, setText] = useState(shown);
  const [bad, setBad] = useState(false);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const v = Number(text.trim());
    const ok =
      text.trim() !== "" &&
      Number.isFinite(v) &&
      (allowNegative || v > 0) &&
      (!integer || Number.isInteger(v));
    setBad(!ok);
    if (!ok) return;
    if (v !== +shown) onCommit(v);
  };
  return (
    <>
      <label htmlFor={testId} className={changed ? "text-[var(--ws-accent)]" : undefined}>
        {label}
      </label>
      <span className="flex items-center gap-1">
        <input
          id={testId}
          data-testid={testId}
          inputMode="decimal"
          value={text}
          aria-invalid={bad}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") {
              setText(shown);
              setBad(false);
            }
          }}
          className={
            "data w-20 border bg-[var(--ws-raised)] px-1 py-0.5 text-right text-[11px] " +
            (bad ? "border-err" : "border-[var(--ws-border)]")
          }
        />
        <span className="data w-6 text-[10px] text-[var(--ws-muted)]">{unit}</span>
      </span>
    </>
  );
}
