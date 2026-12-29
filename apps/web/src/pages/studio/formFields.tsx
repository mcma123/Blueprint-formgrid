import { useEffect, useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { FormOutline, FormPath, Pt } from "@formgrid/design-schema";
import { cn } from "../../lib/cn";

/**
 * Inputs shared by the free-form editors (Phase 10): a number typed and committed on Enter or
 * blur, a point, and an outline/path editor (lines and three-point arcs, or a circle).
 */

export function NumField({
  label,
  value,
  onCommit,
  unit = "m",
  min,
  testId,
  className,
}: {
  label: string;
  value: number | undefined;
  onCommit: (v: number) => void;
  unit?: string;
  min?: number;
  testId?: string;
  className?: string;
}) {
  const shown = value === undefined ? "" : String(+value.toFixed(6));
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  // Read the input itself: a blur can arrive before React has re-rendered the typed text.
  const commit = (raw: string) => {
    const v = Number(raw.replace(",", "."));
    if (raw.trim() === "" || !Number.isFinite(v) || (min !== undefined && v < min)) {
      setText(shown);
      return;
    }
    if (v !== value) onCommit(v);
  };
  return (
    <label className={cn("flex items-center gap-1.5", className)}>
      <span className="label-tech w-20 shrink-0 text-[9px] text-[var(--ws-muted)]">{label}</span>
      <input
        data-testid={testId}
        inputMode="decimal"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={(e) => commit(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") setText(shown);
        }}
        className="data w-full min-w-0 border border-[var(--ws-border)] bg-transparent px-1.5 py-0.5 text-[11.5px]"
      />
      <span className="data w-5 text-[10px] text-[var(--ws-muted)]">{unit}</span>
    </label>
  );
}

export function PointField({
  label,
  value,
  onCommit,
  axes = ["x", "y"],
  unit = "m",
}: {
  label: string;
  value: readonly number[];
  onCommit: (v: number[]) => void;
  axes?: string[];
  unit?: string;
}) {
  return (
    <div className="space-y-0.5">
      <p className="label-tech text-[9px] text-[var(--ws-muted)]">{label}</p>
      <div className="grid gap-1" style={{ gridTemplateColumns: `repeat(${axes.length}, 1fr)` }}>
        {axes.map((a, i) => (
          <NumField
            key={a}
            label={a}
            unit={unit}
            value={value[i]}
            onCommit={(v) => onCommit(value.map((x, k) => (k === i ? v : x)))}
            className="[&>span:first-child]:w-3"
          />
        ))}
      </div>
    </div>
  );
}

type Segs = { start: Pt; segments: FormPath["segments"] };

/** Edit a path's points: line or arc per segment, add a point after one, remove one. */
export function PathEditor<P extends Segs>({
  path,
  onChange,
  axes = ["x", "y"],
  closed,
  unit = "m",
}: {
  path: P;
  onChange: (p: P, label: string) => void;
  axes?: [string, string];
  /** Closed outlines keep their last point on the start. */
  closed?: boolean;
  unit?: string;
}) {
  const set = (fn: (q: P) => void, label: string) => {
    const q = JSON.parse(JSON.stringify(path)) as P;
    fn(q);
    if (closed) q.segments[q.segments.length - 1]!.to = q.start;
    onChange(q, label);
  };
  const last = path.segments.length - 1;
  return (
    <div className="space-y-1.5">
      <PointField
        label="Start"
        axes={axes}
        unit={unit}
        value={path.start}
        onCommit={(v) => set((q) => (q.start = v as Pt), "moved the start point")}
      />
      {path.segments.map((s, i) => (
        <div key={i} className="space-y-1 border-l-2 border-[var(--ws-border)] pl-2">
          <div className="flex items-center gap-1">
            <span className="label-tech text-[9px] text-[var(--ws-muted)]">Segment {i + 1}</span>
            <select
              value={s.type}
              onChange={(e) =>
                set(
                  (q) => {
                    const from = i === 0 ? q.start : q.segments[i - 1]!.to;
                    const to = q.segments[i]!.to;
                    q.segments[i] =
                      e.target.value === "arc"
                        ? {
                            type: "arc",
                            through: [
                              (from[0] + to[0]) / 2 - (to[1] - from[1]) / 6,
                              (from[1] + to[1]) / 2 + (to[0] - from[0]) / 6,
                            ],
                            to,
                          }
                        : { type: "line", to };
                  },
                  `segment ${i + 1} made ${e.target.value === "arc" ? "an arc" : "straight"}`,
                )
              }
              className="ml-auto border border-[var(--ws-border)] bg-transparent px-1 text-[11px]"
            >
              <option value="line">straight</option>
              <option value="arc">arc</option>
            </select>
            <button
              title="Add a point in the middle of this segment"
              aria-label={`Split segment ${i + 1}`}
              onClick={() =>
                set(
                  (q) => {
                    const from = i === 0 ? q.start : q.segments[i - 1]!.to;
                    const sg = q.segments[i]!;
                    const mid: Pt =
                      sg.type === "arc"
                        ? sg.through
                        : [(from[0] + sg.to[0]) / 2, (from[1] + sg.to[1]) / 2];
                    q.segments.splice(i, 1, { type: "line", to: mid }, { type: "line", to: sg.to });
                  },
                  `split segment ${i + 1}`,
                )
              }
              className="border border-[var(--ws-border)] p-0.5 hover:border-[var(--ws-accent)]"
            >
              <Plus size={11} />
            </button>
            {path.segments.length > (closed ? 2 : 1) && (
              <button
                title="Remove this segment's end point"
                aria-label={`Remove segment ${i + 1}`}
                onClick={() =>
                  set((q) => {
                    if (closed && i === last) q.segments.splice(i - 1, 1);
                    else q.segments.splice(i, 1);
                  }, `removed a point`)
                }
                className="border border-[var(--ws-border)] p-0.5 hover:border-err"
              >
                <Minus size={11} />
              </button>
            )}
          </div>
          {s.type === "arc" && (
            <PointField
              label="Through (a point on the arc)"
              axes={axes}
              unit={unit}
              value={s.through}
              onCommit={(v) =>
                set(
                  (q) => {
                    const sg = q.segments[i]!;
                    if (sg.type === "arc") sg.through = v as Pt;
                  },
                  `reshaped arc ${i + 1}`,
                )
              }
            />
          )}
          {!(closed && i === last) && (
            <PointField
              label="To"
              axes={axes}
              unit={unit}
              value={s.to}
              onCommit={(v) => set((q) => (q.segments[i]!.to = v as Pt), `moved point ${i + 1}`)}
            />
          )}
        </div>
      ))}
    </div>
  );
}

const rect = (c: Pt, r: number): FormOutline => ({
  shape: "path",
  start: [c[0] - r, c[1] - r],
  segments: [
    { type: "line", to: [c[0] + r, c[1] - r] },
    { type: "line", to: [c[0] + r, c[1] + r] },
    { type: "line", to: [c[0] - r, c[1] + r] },
    { type: "line", to: [c[0] - r, c[1] - r] },
  ],
});

/** A closed outline: a circle, or a path of lines and arcs ending at its start. */
export function OutlineEditor<O extends FormOutline>({
  outline,
  onChange,
  axes = ["x", "y"],
  unit = "m",
}: {
  outline: O;
  onChange: (o: O, label: string) => void;
  axes?: [string, string];
  unit?: string;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex gap-1">
        {(["circle", "path"] as const).map((sh) => (
          <button
            key={sh}
            aria-pressed={outline.shape === sh}
            onClick={() => {
              if (outline.shape === sh) return;
              if (sh === "path" && outline.shape === "circle")
                onChange(rect(outline.center, outline.radius) as O, "outline made a polygon");
              else if (sh === "circle" && outline.shape === "path")
                onChange(
                  { shape: "circle", center: outline.start, radius: 1 } as O,
                  "outline made a circle",
                );
            }}
            className={cn(
              "label-tech border px-2 py-0.5 text-[9px]",
              outline.shape === sh
                ? "border-[var(--ws-accent)] text-[var(--ws-accent)]"
                : "border-[var(--ws-border)]",
            )}
          >
            {sh === "circle" ? "Circle" : "Lines & arcs"}
          </button>
        ))}
      </div>
      {outline.shape === "circle" ? (
        <>
          <PointField
            label="Centre"
            axes={axes}
            unit={unit}
            value={outline.center}
            onCommit={(v) => onChange({ ...outline, center: v as Pt }, "moved the centre")}
          />
          <NumField
            label="Radius"
            unit={unit}
            value={outline.radius}
            min={0.000001}
            onCommit={(v) => onChange({ ...outline, radius: v }, `radius ${v} ${unit}`)}
          />
        </>
      ) : (
        <PathEditor
          path={outline}
          closed
          axes={axes}
          unit={unit}
          onChange={(p, label) => onChange(p as O, label)}
        />
      )}
    </div>
  );
}
