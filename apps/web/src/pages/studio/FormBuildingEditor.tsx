import { useCallback, useMemo, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { Copy, DoorOpen, Layers, Plus, RectangleHorizontal, Trash2 } from "lucide-react";
import {
  FORM_ROLES,
  FORM_TEMPLATES,
  ROOM_TYPES,
  addFormLevel,
  addFormOpening,
  addFormSpace,
  addFromTemplate,
  deleteElement,
  deleteFormLevel,
  deleteFormOpening,
  deleteFormSpace,
  describeFormChanges,
  duplicateElement,
  flattenPath,
  formBuildingExpectation,
  moveElement,
  outlineArea,
  outlinePoints,
  pathLength,
  setArcThrough,
  setPathPoint,
  updateElement,
  updateFormLevel,
  updateFormOpening,
  updateFormSpace,
  validateFormEdit,
  type FormBuildingSpecification,
  type FormElement,
  type FormGeometry,
  type FormOutline,
  type FormTemplateId,
  type Pt,
} from "@formgrid/design-schema";
import { api } from "../../../../../convex/_generated/api";
import type { Id } from "../../../../../convex/_generated/dataModel";
import { errorText } from "../../lib/errors";
import { cn } from "../../lib/cn";
import { ApplyBar } from "./ApplyBar";
import { NumField, OutlineEditor, PathEditor, PointField } from "./formFields";
import { useEditHistory } from "./useEditHistory";

/**
 * Free-form building editor (Phase 10, ADR-018): continue an agent's (or your own) free-form
 * building by hand. Every change is a pending edit on a copy of the 2.0 specification, checked
 * live with the backend's own parser; Apply sends it through `modifyBuilding` and IfcOpenShell
 * rebuilds and measures a new revision. Plan view is north up, metres.
 */

type Spec = FormBuildingSpecification;
type Sel = { kind: "element" | "opening" | "space" | "level"; id: string } | null;
type Drag =
  | { kind: "move"; id: string; last: Pt }
  | { kind: "point"; id: string; index: number; outline: boolean }
  | { kind: "through"; id: string; seg: number; outline: boolean }
  | { kind: "center"; id: string }
  | { kind: "radius"; id: string }
  | { kind: "opening"; id: string };

const ACCENT = "#2563eb";
const ERR = "#dc2626";
const fmt = (v: number) => `${+v.toFixed(3)}`;

/** Point and tangent at `d` along a path (flattened within 0.5 mm). */
function along(path: Parameters<typeof flattenPath>[0], d: number): { p: Pt; t: Pt } {
  const pts = flattenPath(path, 0.0005);
  let left = d;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i]!, pts[i + 1]!];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len > 0 && left <= len) {
      const k = left / len;
      return {
        p: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k],
        t: [(b[0] - a[0]) / len, (b[1] - a[1]) / len],
      };
    }
    left -= len;
  }
  const [a, b] = [pts[pts.length - 2]!, pts[pts.length - 1]!];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return { p: b, t: [(b[0] - a[0]) / len, (b[1] - a[1]) / len] };
}

/** Distance along a path to the point nearest `q`. */
function nearestAlong(path: Parameters<typeof flattenPath>[0], q: Pt): number {
  const pts = flattenPath(path, 0.0005);
  let best = Infinity;
  let at = 0;
  let acc = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [a, b] = [pts[i]!, pts[i + 1]!];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len === 0) continue;
    const t = Math.max(
      0,
      Math.min(1, ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / (len * len)),
    );
    const dist = Math.hypot(a[0] + (b[0] - a[0]) * t - q[0], a[1] + (b[1] - a[1]) * t - q[1]);
    if (dist < best) {
      best = dist;
      at = acc + t * len;
    }
    acc += len;
  }
  return at;
}

const outlinePath = (o: FormOutline) => {
  const pts = outlinePoints(o, 0.005);
  return `M ${pts.map((p) => `${p[0]} ${-p[1]}`).join(" L ")} Z`;
};

/** The element's plan footprint as SVG (walls as their thickness band). */
function Shape({
  el,
  stroke,
  fill,
  w,
}: {
  el: FormElement;
  stroke: string;
  fill: string;
  w: number;
}) {
  const g = el.geometry;
  switch (g.type) {
    case "wall": {
      const pts = flattenPath(g.path, 0.005);
      return (
        <polyline
          points={pts.map((p) => `${p[0]},${-p[1]}`).join(" ")}
          fill="none"
          stroke={stroke}
          strokeOpacity={0.85}
          strokeWidth={g.thickness}
          strokeLinejoin="miter"
        />
      );
    }
    case "extrusion":
      return (
        <path
          d={[g.outline, ...(g.holes ?? [])].map(outlinePath).join(" ")}
          fillRule="evenodd"
          fill={fill}
          stroke={stroke}
          strokeWidth={w}
        />
      );
    case "box":
      return (
        <rect
          x={g.min[0]}
          y={-g.max[1]}
          width={g.max[0] - g.min[0]}
          height={g.max[1] - g.min[1]}
          fill={fill}
          stroke={stroke}
          strokeWidth={w}
        />
      );
    case "dome":
      return (
        <g>
          <circle
            cx={g.center[0]}
            cy={-g.center[1]}
            r={g.radius}
            fill={fill}
            stroke={stroke}
            strokeWidth={w}
          />
          <circle
            cx={g.center[0]}
            cy={-g.center[1]}
            r={g.radius - g.thickness}
            fill="none"
            stroke={stroke}
            strokeWidth={w / 2}
            strokeDasharray={`${w * 4} ${w * 3}`}
          />
        </g>
      );
    case "revolution": {
      const prof = outlinePoints(g.profile, 0.005);
      const rmax = Math.max(...prof.map((p) => p[0]));
      const rmin = Math.min(...prof.map((p) => p[0]));
      return (
        <g>
          <circle
            cx={g.center[0]}
            cy={-g.center[1]}
            r={rmax}
            fill={fill}
            stroke={stroke}
            strokeWidth={w}
          />
          {rmin > 0 && (
            <circle
              cx={g.center[0]}
              cy={-g.center[1]}
              r={rmin}
              fill="var(--ws-bg, #fff)"
              stroke={stroke}
              strokeWidth={w}
            />
          )}
        </g>
      );
    }
    case "loft":
      return (
        <g>
          {g.sections.map((s, i) => (
            <path
              key={i}
              d={outlinePath(s.outline)}
              fill={i === 0 ? fill : "none"}
              stroke={stroke}
              strokeWidth={w}
              strokeDasharray={i ? `${w * 4} ${w * 3}` : undefined}
            />
          ))}
        </g>
      );
  }
}

export function FormBuildingEditor({
  base,
  revisionId,
  projectId,
  initialSelection,
  fromVersion1,
  onCancel,
}: {
  base: Spec;
  revisionId: Id<"designRevisions">;
  projectId: Id<"projects">;
  /** An element picked in the 3D view before opening the editor. */
  initialSelection?: string | null;
  /** Set when `base` was just converted from a room layout ("Make free-form"). */
  fromVersion1?: boolean;
  /** Leave the editor (used to go back from an unapplied "Make free-form"). */
  onCancel?: () => void;
}) {
  const hist = useEditHistory<Spec>(base, `${revisionId}${fromVersion1 ? ":converted" : ""}`);
  const spec = hist.value;
  const check = useMemo(() => validateFormEdit(spec), [spec]);
  const [levelId, setLevelId] = useState(() => {
    const el = base.building.elements.find((e) => e.id === initialSelection);
    return el?.level ?? base.building.levels[0]!.id;
  });
  const level = spec.building.levels.find((l) => l.id === levelId) ?? spec.building.levels[0]!;
  const [sel, setSel] = useState<Sel>(
    initialSelection ? { kind: "element", id: initialSelection } : null,
  );
  const [fine, setFine] = useState(false);
  const grid = fine ? 0.001 : 0.05;
  const snap = (v: number) => Math.round(v / grid) * grid;
  const snapPt = (p: Pt): Pt => [+snap(p[0]).toFixed(9), +snap(p[1]).toFixed(9)];

  const dragging = useRef(false);
  const edit = useCallback(
    (next: Spec | null, label: string, inDrag = false, final = true) => {
      if (!next) return;
      if (inDrag && dragging.current) hist.replace(next, label);
      else hist.push(next, label);
      dragging.current = inDrag && !final;
    },
    [hist],
  );
  const safe = <T,>(f: () => T): T | null => {
    try {
      return f();
    } catch {
      return null;
    }
  };

  // Frame: the authored extent of the starting building (stable while editing).
  const frame = useMemo(() => {
    const e = safe(() => formBuildingExpectation(base).bbox);
    const [x0, y0, x1, y1] = e ? [e.min[0], e.min[1], e.max[0], e.max[1]] : [-10, -10, 10, 10];
    const m = Math.max(x1 - x0, y1 - y0, 4) * 0.3;
    return { x: x0 - m, y: -(y1 + m), w: x1 - x0 + 2 * m, h: y1 - y0 + 2 * m };
  }, [base]);
  const w = frame.w / 400; // one "pixel" of stroke at the default zoom
  const centre: Pt = [snap(frame.x + frame.w / 2), snap(-(frame.y + frame.h / 2))];

  const svg = useRef<SVGSVGElement>(null);
  const toPlan = (e: React.PointerEvent): Pt => {
    const el = svg.current!;
    const pt = el.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const p = pt.matrixTransform(el.getScreenCTM()!.inverse());
    return [p.x, -p.y];
  };
  const [drag, setDrag] = useState<Drag | null>(null);
  const begin = (e: React.PointerEvent, d: Drag, s: Sel) => {
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    setFine(e.shiftKey);
    setSel(s);
    setDrag(d);
    dragging.current = false;
  };
  const el = (id: string) => spec.building.elements.find((x) => x.id === id);
  const onMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const q = toPlan(e);
    if (drag.kind === "move") {
      const [dx, dy] = [snap(q[0] - drag.last[0]), snap(q[1] - drag.last[1])];
      if (!dx && !dy) return;
      edit(
        safe(() => moveElement(spec, drag.id, dx, dy)),
        `Moved ${el(drag.id)?.name ?? drag.id}`,
        true,
        false,
      );
      setDrag({ ...drag, last: [drag.last[0] + dx, drag.last[1] + dy] });
      return;
    }
    if (drag.kind === "opening") {
      const o = spec.building.openings.find((x) => x.id === drag.id);
      const host = o && el(o.host);
      if (!o || host?.geometry.type !== "wall") return;
      const len = pathLength(host.geometry.path);
      const d = Math.min(
        Math.max(o.width / 2, snap(nearestAlong(host.geometry.path, q))),
        len - o.width / 2,
      );
      edit(
        safe(() => updateFormOpening(spec, o.id, { distance: +d.toFixed(9) })),
        `Moved ${o.kind} ${o.id}`,
        true,
        false,
      );
      return;
    }
    const target = el(drag.id);
    if (!target) return;
    const p = snapPt(q);
    const geo = (g: FormGeometry) =>
      edit(
        safe(() => updateElement(spec, target.id, (x) => ({ ...x, geometry: g }))),
        `Reshaped ${target.name ?? target.id}`,
        true,
        false,
      );
    const g = target.geometry;
    if (drag.kind === "point" || drag.kind === "through") {
      const d = drag;
      const fn = <P extends Parameters<typeof setPathPoint>[0]>(path: P): P =>
        d.kind === "point" ? setPathPoint(path, d.index, p) : setArcThrough(path, d.seg, p);
      if (g.type === "wall") geo({ ...g, path: fn(g.path) });
      else if (g.type === "extrusion" && g.outline.shape === "path") {
        let o = fn(g.outline);
        // A closed outline's last point stays on its start.
        if (drag.kind === "point" && drag.index === 0) o = setPathPoint(o, o.segments.length, p);
        geo({ ...g, outline: o });
      }
    } else if (drag.kind === "center") {
      if (g.type === "dome" || g.type === "revolution") geo({ ...g, center: p });
      else if (g.type === "extrusion" && g.outline.shape === "circle")
        geo({ ...g, outline: { ...g.outline, center: p } });
    } else if (drag.kind === "radius") {
      if (g.type === "dome") {
        const r = Math.max(
          g.thickness + grid,
          snap(Math.hypot(q[0] - g.center[0], q[1] - g.center[1])),
        );
        geo({ ...g, radius: +r.toFixed(9) });
      } else if (g.type === "extrusion" && g.outline.shape === "circle") {
        const c = g.outline.center;
        const r = Math.max(grid, snap(Math.hypot(q[0] - c[0], q[1] - c[1])));
        geo({ ...g, outline: { ...g.outline, radius: +r.toFixed(9) } });
      }
    }
  };
  const onUp = () => {
    setDrag(null);
    dragging.current = false;
  };

  const modify = useMutation(api.specifications.modifyBuilding);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      await modify({
        projectId,
        baseRevisionId: revisionId,
        spec,
        summary:
          `${fromVersion1 ? "made free-form; " : ""}${describeFormChanges(base, spec)}`.slice(
            0,
            400,
          ),
      });
      hist.discard();
    } catch (e) {
      setError(errorText(e).message);
    } finally {
      setBusy(false);
    }
  };

  const onLevel = spec.building.elements.filter((x) => x.level === level.id);
  const others = spec.building.elements.filter((x) => x.level !== level.id);
  const selEl = sel?.kind === "element" ? el(sel.id) : undefined;
  const selOpening =
    sel?.kind === "opening" ? spec.building.openings.find((o) => o.id === sel.id) : undefined;
  const selSpace =
    sel?.kind === "space" ? spec.building.spaces.find((x) => x.id === sel.id) : undefined;
  const bad = (id: string) => check.byId.has(id);
  const walls = spec.building.elements.filter((x) => x.geometry.type === "wall");
  const R = w * 5;

  const handles = (() => {
    if (!selEl || selEl.level !== level.id) return null;
    const g = selEl.geometry;
    const out: React.ReactNode[] = [];
    const pathHandles = (
      path: {
        start: Pt;
        segments: ({ type: "line"; to: Pt } | { type: "arc"; through: Pt; to: Pt })[];
      },
      outline: boolean,
    ) => {
      const pts = [path.start, ...path.segments.map((s) => s.to)];
      const lastIdx = outline ? pts.length - 1 : pts.length;
      pts
        .slice(0, lastIdx)
        .forEach((p, i) =>
          out.push(
            <circle
              key={`p${i}`}
              data-testid={`handle-point-${i}`}
              cx={p[0]}
              cy={-p[1]}
              r={R}
              fill="#fff"
              stroke={ACCENT}
              strokeWidth={w * 1.5}
              className="cursor-move"
              onPointerDown={(e) =>
                begin(e, { kind: "point", id: selEl.id, index: i, outline }, sel)
              }
            />,
          ),
        );
      path.segments.forEach((s, i) => {
        if (s.type === "arc")
          out.push(
            <rect
              key={`t${i}`}
              data-testid={`handle-arc-${i}`}
              x={s.through[0] - R}
              y={-s.through[1] - R}
              width={R * 2}
              height={R * 2}
              transform={`rotate(45 ${s.through[0]} ${-s.through[1]})`}
              fill={ACCENT}
              className="cursor-move"
              onPointerDown={(e) =>
                begin(e, { kind: "through", id: selEl.id, seg: i, outline }, sel)
              }
            />,
          );
      });
    };
    if (g.type === "wall") pathHandles(g.path, false);
    if (g.type === "extrusion" && g.outline.shape === "path") pathHandles(g.outline, true);
    const c =
      g.type === "dome" || g.type === "revolution"
        ? g.center
        : g.type === "extrusion" && g.outline.shape === "circle"
          ? g.outline.center
          : null;
    if (c)
      out.push(
        <circle
          key="c"
          data-testid="handle-center"
          cx={c[0]}
          cy={-c[1]}
          r={R}
          fill={ACCENT}
          className="cursor-move"
          onPointerDown={(e) => begin(e, { kind: "center", id: selEl.id }, sel)}
        />,
      );
    const r =
      g.type === "dome"
        ? g.radius
        : g.type === "extrusion" && g.outline.shape === "circle"
          ? g.outline.radius
          : null;
    if (c && r !== null)
      out.push(
        <g key="r">
          <line
            x1={c[0]}
            y1={-c[1]}
            x2={c[0] + r}
            y2={-c[1]}
            stroke={ACCENT}
            strokeWidth={w}
            strokeDasharray={`${w * 3} ${w * 2}`}
          />
          <circle
            data-testid="handle-radius"
            cx={c[0] + r}
            cy={-c[1]}
            r={R}
            fill="#fff"
            stroke={ACCENT}
            strokeWidth={w * 1.5}
            className="cursor-ew-resize"
            onPointerDown={(e) => begin(e, { kind: "radius", id: selEl.id }, sel)}
          />
          <text
            x={c[0] + r / 2}
            y={-c[1] - R * 1.5}
            fontSize={w * 11}
            textAnchor="middle"
            fill={ACCENT}
          >
            r {fmt(r)} m
          </text>
        </g>,
      );
    if (g.type === "wall") {
      const mid = along(g.path, pathLength(g.path) / 2);
      out.push(
        <text
          key="len"
          x={mid.p[0]}
          y={-mid.p[1] - g.thickness - R}
          fontSize={w * 11}
          textAnchor="middle"
          fill={ACCENT}
        >
          {fmt(pathLength(g.path))} m
        </text>,
      );
    }
    return out;
  })();

  const geometryInspector = (x: FormElement) => {
    const g = x.geometry;
    const set = (patch: Partial<FormGeometry>, label: string) =>
      edit(
        safe(() =>
          updateElement(spec, x.id, (e) => ({
            ...e,
            geometry: { ...e.geometry, ...patch } as FormGeometry,
          })),
        ),
        `${x.name ?? x.id}: ${label}`,
      );
    const num = (k: string, label: string, v: number | undefined, min?: number) => (
      <NumField
        key={k}
        label={label}
        value={v}
        {...(min !== undefined ? { min } : {})}
        testId={`form-${k}`}
        onCommit={(n) => set({ [k]: n } as Partial<FormGeometry>, `${label} ${n} m`)}
      />
    );
    switch (g.type) {
      case "wall":
        return (
          <>
            {num("thickness", "Thickness", g.thickness, 0.001)}
            {num("height", "Height", g.height, 0.001)}
            {num("base", "Base (z)", g.base)}
            <p className="data text-[10.5px] text-[var(--ws-muted)]">
              Length along its centreline: {fmt(pathLength(g.path))} m
            </p>
            <PathEditor path={g.path} onChange={(p, l) => set({ path: p }, l)} />
          </>
        );
      case "extrusion":
        return (
          <>
            {num("height", "Height", g.height, 0.001)}
            {num("base", "Base (z)", g.base)}
            <p className="data text-[10.5px] text-[var(--ws-muted)]">
              Plan area:{" "}
              {fmt(
                outlineArea(g.outline) - (g.holes ?? []).reduce((a, h) => a + outlineArea(h), 0),
              )}{" "}
              m²
            </p>
            <OutlineEditor outline={g.outline} onChange={(o, l) => set({ outline: o }, l)} />
          </>
        );
      case "box":
        return (
          <>
            <PointField
              label="Min corner"
              axes={["x", "y", "z"]}
              value={g.min}
              onCommit={(v) => set({ min: v as [number, number, number] }, "min corner")}
            />
            <PointField
              label="Max corner"
              axes={["x", "y", "z"]}
              value={g.max}
              onCommit={(v) => set({ max: v as [number, number, number] }, "max corner")}
            />
          </>
        );
      case "dome":
        return (
          <>
            <PointField
              label="Centre"
              value={g.center}
              onCommit={(v) => set({ center: v as Pt }, "centre")}
            />
            {num("base", "Base (z)", g.base)}
            {num("radius", "Radius", g.radius, 0.001)}
            {num("rise", "Rise", g.rise ?? g.radius, 0.001)}
            {num("thickness", "Shell", g.thickness, 0.001)}
          </>
        );
      case "revolution":
        return (
          <>
            <PointField
              label="Axis at"
              value={g.center}
              onCommit={(v) => set({ center: v as Pt }, "axis")}
            />
            {num("base", "Base (z)", g.base)}
            {num("angle", "Angle (°)", g.angle, 0.001)}
            <p className="label-tech text-[9px] text-[var(--ws-muted)]">
              Profile (radius r, height z)
            </p>
            <OutlineEditor
              outline={g.profile}
              axes={["r", "z"]}
              onChange={(o, l) => set({ profile: o }, `profile: ${l}`)}
            />
          </>
        );
      case "loft":
        return (
          <>
            {g.sections.map((s, i) => (
              <div key={i} className="space-y-1 border-l-2 border-[var(--ws-border)] pl-2">
                <NumField
                  label={`Section ${i + 1} z`}
                  value={s.z}
                  onCommit={(z) =>
                    set(
                      { sections: g.sections.map((t, k) => (k === i ? { ...t, z } : t)) },
                      `section ${i + 1} height`,
                    )
                  }
                />
                <OutlineEditor
                  outline={s.outline}
                  onChange={(o, l) =>
                    set(
                      { sections: g.sections.map((t, k) => (k === i ? { ...t, outline: o } : t)) },
                      `section ${i + 1}: ${l}`,
                    )
                  }
                />
              </div>
            ))}
            {g.sections.length < 20 && (
              <button
                onClick={() => {
                  const last = g.sections[g.sections.length - 1]!;
                  set(
                    { sections: [...g.sections, { z: last.z + 3, outline: last.outline }] },
                    "added a section",
                  );
                }}
                className="label-tech border border-[var(--ws-border)] px-2 py-0.5 text-[9px] hover:border-[var(--ws-accent)]"
              >
                + Section
              </button>
            )}
          </>
        );
    }
  };

  return (
    <div className="flex h-full min-h-0" data-testid="form-building-editor">
      <aside
        className="w-56 shrink-0 overflow-auto border-r border-[var(--ws-border)] bg-[var(--ws-panel)] p-2 text-[12px]"
        aria-label="Building elements"
      >
        <div className="mb-2 flex items-center gap-1">
          <Layers size={12} aria-hidden />
          <select
            data-testid="form-level"
            value={level.id}
            onChange={(e) => setLevelId(e.target.value)}
            className="min-w-0 flex-1 border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
          >
            {spec.building.levels.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name} ({fmt(l.elevation)} m)
              </option>
            ))}
          </select>
          <button
            title="Add a level on top"
            aria-label="Add level"
            onClick={() => {
              const r = addFormLevel(spec);
              edit(r.spec, "Added a level");
              setLevelId(r.id);
              setSel({ kind: "level", id: r.id });
            }}
            className="border border-[var(--ws-border)] p-0.5 hover:border-[var(--ws-accent)]"
          >
            <Plus size={11} />
          </button>
        </div>
        <button
          onClick={() => setSel({ kind: "level", id: level.id })}
          className="label-tech mb-2 text-[9px] text-[var(--ws-accent)] hover:underline"
        >
          Level settings
        </button>
        <label className="mb-2 block">
          <span className="label-tech text-[9px] text-[var(--ws-muted)]">Add element</span>
          <select
            data-testid="form-add"
            value=""
            onChange={(e) => {
              const t = e.target.value as FormTemplateId;
              if (!t) return;
              const r = addFromTemplate(spec, t, level.id, centre);
              edit(r.spec, `Added ${FORM_TEMPLATES.find((x) => x.id === t)!.label}`);
              setSel({ kind: "element", id: r.id });
            }}
            className="mt-0.5 w-full border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
          >
            <option value="">Choose…</option>
            {FORM_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        {FORM_ROLES.filter((role) => onLevel.some((x) => x.role === role)).map((role) => (
          <section key={role} className="mb-2">
            <h4 className="label-tech text-[9px] text-[var(--ws-muted)]">{role}</h4>
            {onLevel
              .filter((x) => x.role === role)
              .map((x) => (
                <button
                  key={x.id}
                  data-testid={`form-tree-${x.id}`}
                  onClick={() => setSel({ kind: "element", id: x.id })}
                  className={cn(
                    "block w-full truncate px-1 py-0.5 text-left",
                    sel?.id === x.id && "bg-[var(--ws-accent)]/10 text-[var(--ws-accent)]",
                    bad(x.id) && "text-err",
                  )}
                >
                  {x.name ?? x.id}{" "}
                  <span className="text-[var(--ws-muted)]">· {x.geometry.type}</span>
                </button>
              ))}
          </section>
        ))}
        <section className="mb-2">
          <h4 className="label-tech flex items-center text-[9px] text-[var(--ws-muted)]">
            spaces
            <button
              aria-label="Add space"
              onClick={() => {
                const r = addFormSpace(spec, level.id, centre);
                edit(r.spec, "Added a space");
                setSel({ kind: "space", id: r.id });
              }}
              className="ml-auto"
            >
              <Plus size={11} />
            </button>
          </h4>
          {spec.building.spaces
            .filter((x) => x.level === level.id)
            .map((x) => (
              <button
                key={x.id}
                onClick={() => setSel({ kind: "space", id: x.id })}
                className={cn(
                  "block w-full truncate px-1 py-0.5 text-left",
                  sel?.id === x.id && "text-[var(--ws-accent)]",
                  bad(x.id) && "text-err",
                )}
              >
                {x.name}
              </button>
            ))}
        </section>
        <section>
          <h4 className="label-tech text-[9px] text-[var(--ws-muted)]">openings</h4>
          {spec.building.openings
            .filter((o) => el(o.host)?.level === level.id)
            .map((o) => (
              <button
                key={o.id}
                onClick={() => setSel({ kind: "opening", id: o.id })}
                className={cn(
                  "block w-full truncate px-1 py-0.5 text-left",
                  sel?.id === o.id && "text-[var(--ws-accent)]",
                  bad(o.id) && "text-err",
                )}
              >
                {o.kind} {o.id} <span className="text-[var(--ws-muted)]">in {o.host}</span>
              </button>
            ))}
        </section>
      </aside>

      <div className="relative min-w-0 flex-1 bg-[#f7f8fa]">
        <svg
          ref={svg}
          data-testid="form-plan"
          className="h-full w-full touch-none select-none"
          viewBox={`${frame.x} ${frame.y} ${frame.w} ${frame.h}`}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerDown={() => setSel(null)}
        >
          {others.map((x) => (
            <g key={x.id} opacity={0.15} pointerEvents="none">
              <Shape el={x} stroke="#64748b" fill="#94a3b833" w={w} />
            </g>
          ))}
          {spec.building.spaces
            .filter((x) => x.level === level.id)
            .map((x) => {
              const pts = outlinePoints(x.outline, 0.01);
              const c = pts.reduce(
                (a, p) => [a[0] + p[0] / pts.length, a[1] + p[1] / pts.length],
                [0, 0],
              );
              return (
                <g
                  key={x.id}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSel({ kind: "space", id: x.id });
                  }}
                >
                  <path
                    d={[x.outline, ...(x.holes ?? [])].map(outlinePath).join(" ")}
                    fillRule="evenodd"
                    fill={sel?.id === x.id ? "#2563eb22" : "#e0e7ff66"}
                    stroke={bad(x.id) ? ERR : "#a5b4fc"}
                    strokeWidth={w}
                  />
                  <text
                    x={c[0]}
                    y={-c[1]}
                    fontSize={w * 11}
                    textAnchor="middle"
                    fill="#334155"
                    pointerEvents="none"
                  >
                    {x.name} ·{" "}
                    {fmt(
                      outlineArea(x.outline) -
                        (x.holes ?? []).reduce((a, h) => a + outlineArea(h), 0),
                    )}{" "}
                    m²
                  </text>
                </g>
              );
            })}
          {onLevel.map((x) => (
            <g
              key={x.id}
              data-testid={`form-shape-${x.id}`}
              className="cursor-move"
              onPointerDown={(e) =>
                begin(e, { kind: "move", id: x.id, last: toPlan(e) }, { kind: "element", id: x.id })
              }
            >
              <Shape
                el={x}
                stroke={bad(x.id) ? ERR : sel?.id === x.id ? ACCENT : "#334155"}
                fill={sel?.id === x.id ? "#2563eb26" : "#47556926"}
                w={w}
              />
            </g>
          ))}
          {spec.building.openings.map((o) => {
            const host = el(o.host);
            if (!host || host.level !== level.id || host.geometry.type !== "wall") return null;
            const { p, t } = along(host.geometry.path, o.distance);
            const half = o.width / 2;
            return (
              <line
                key={o.id}
                data-testid={`form-opening-${o.id}`}
                x1={p[0] - t[0] * half}
                y1={-(p[1] - t[1] * half)}
                x2={p[0] + t[0] * half}
                y2={-(p[1] + t[1] * half)}
                stroke={bad(o.id) ? ERR : o.kind === "door" ? "#b45309" : "#0284c7"}
                strokeWidth={host.geometry.thickness * 1.3}
                className="cursor-ew-resize"
                onPointerDown={(e) =>
                  begin(e, { kind: "opening", id: o.id }, { kind: "opening", id: o.id })
                }
              />
            );
          })}
          {handles}
        </svg>
        <p className="label-tech pointer-events-none absolute bottom-2 left-2 text-[9px] text-[#5b6672]">
          {hist.count > 0 ? "Preview — not built · " : ""}north up · {level.name} · metres · grid{" "}
          {fine ? "1 mm (Shift)" : "50 mm"}
        </p>
        <ApplyBar
          className="absolute right-2 bottom-2 z-10 max-w-md"
          count={hist.count + (fromVersion1 ? 1 : 0)}
          labels={
            fromVersion1
              ? ["Made free-form (same walls, rooms, openings, slab and roof)", ...hist.labels]
              : hist.labels
          }
          problems={check.issues}
          busy={busy}
          error={error}
          canUndo={hist.canUndo}
          canRedo={hist.canRedo}
          onUndo={hist.undo}
          onRedo={hist.redo}
          onApply={() => void apply()}
          onDiscard={() => {
            hist.discard();
            setError(null);
            if (fromVersion1) onCancel?.();
          }}
        />
      </div>

      <aside
        className="w-72 shrink-0 space-y-2 overflow-auto border-l border-[var(--ws-border)] bg-[var(--ws-panel)] p-3 text-[12px]"
        aria-label="Inspector"
        data-testid="form-inspector"
      >
        {selEl ? (
          <>
            <div className="flex items-center gap-1">
              <h3 className="label-tech text-[9.5px] text-[var(--ws-accent)]">{selEl.id}</h3>
              <button
                title="Duplicate"
                aria-label="Duplicate element"
                onClick={() => {
                  const r = duplicateElement(spec, selEl.id);
                  edit(r.spec, `Duplicated ${selEl.name ?? selEl.id}`);
                  setSel({ kind: "element", id: r.id });
                }}
                className="ml-auto border border-[var(--ws-border)] p-1 hover:border-[var(--ws-accent)]"
              >
                <Copy size={11} />
              </button>
              <button
                title="Delete"
                aria-label="Delete element"
                onClick={() => {
                  edit(deleteElement(spec, selEl.id), `Deleted ${selEl.name ?? selEl.id}`);
                  setSel(null);
                }}
                className="border border-[var(--ws-border)] p-1 hover:border-err"
              >
                <Trash2 size={11} />
              </button>
            </div>
            {(check.byId.get(selEl.id) ?? []).map((m, i) => (
              <p key={i} className="text-[11px] text-err">
                {m}
              </p>
            ))}
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Name</span>
              <input
                defaultValue={selEl.name ?? ""}
                key={`n${selEl.id}${selEl.name}`}
                onBlur={(e) =>
                  e.target.value.trim() &&
                  e.target.value !== selEl.name &&
                  edit(
                    updateElement(spec, selEl.id, (x) => ({
                      ...x,
                      name: e.target.value.trim().slice(0, 120),
                    })),
                    "Renamed",
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1.5 py-0.5 text-[11.5px]"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Role</span>
              <select
                value={selEl.role}
                onChange={(e) =>
                  edit(
                    updateElement(spec, selEl.id, (x) => ({
                      ...x,
                      role: e.target.value as FormElement["role"],
                    })),
                    `Role ${e.target.value}`,
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
              >
                {FORM_ROLES.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Level</span>
              <select
                value={selEl.level}
                onChange={(e) =>
                  edit(
                    updateElement(spec, selEl.id, (x) => ({ ...x, level: e.target.value })),
                    "Moved to another level",
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
              >
                {spec.building.levels.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Material</span>
              <input
                defaultValue={selEl.material ?? ""}
                key={`m${selEl.id}${selEl.material}`}
                placeholder="default for its role"
                onBlur={(e) =>
                  e.target.value !== (selEl.material ?? "") &&
                  edit(
                    updateElement(spec, selEl.id, (x) => {
                      const { material: _m, ...rest } = x;
                      return e.target.value.trim()
                        ? { ...rest, material: e.target.value.trim().slice(0, 80) }
                        : rest;
                    }),
                    "Material",
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1.5 py-0.5 text-[11.5px]"
              />
            </label>
            <h4 className="label-tech pt-1 text-[9px] text-[var(--ws-muted)]">
              Geometry · {selEl.geometry.type}
            </h4>
            {geometryInspector(selEl)}
            {selEl.geometry.type === "wall" && (
              <div className="flex gap-1 pt-1">
                {(["door", "window"] as const).map((k) => (
                  <button
                    key={k}
                    data-testid={`form-add-${k}`}
                    onClick={() => {
                      const r = safe(() => addFormOpening(spec, selEl.id, k));
                      if (r) {
                        edit(r.spec, `Added a ${k}`);
                        setSel({ kind: "opening", id: r.id });
                      }
                    }}
                    className="label-tech flex items-center gap-1 border border-[var(--ws-border)] px-2 py-0.5 text-[9px] hover:border-[var(--ws-accent)]"
                  >
                    {k === "door" ? <DoorOpen size={11} /> : <RectangleHorizontal size={11} />} Add{" "}
                    {k}
                  </button>
                ))}
              </div>
            )}
            <h4 className="label-tech pt-1 text-[9px] text-[var(--ws-muted)]">
              Cuts ({selEl.cuts?.length ?? 0})
            </h4>
            {(selEl.cuts ?? []).map((c, k) => (
              <div key={k} className="space-y-1 border-l-2 border-err/40 pl-2">
                <div className="flex items-center">
                  <span className="text-[11px]">
                    Cut {k + 1} · {c.type}
                  </span>
                  <button
                    aria-label={`Remove cut ${k + 1}`}
                    onClick={() =>
                      edit(
                        updateElement(spec, selEl.id, (x) => ({
                          ...x,
                          cuts: (x.cuts ?? []).filter((_, i) => i !== k),
                        })),
                        "Removed a cut",
                      )
                    }
                    className="ml-auto"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                {c.type === "extrusion" && (
                  <>
                    <NumField
                      label="Base (z)"
                      value={c.base}
                      onCommit={(v) =>
                        edit(
                          updateElement(spec, selEl.id, (x) => ({
                            ...x,
                            cuts: (x.cuts ?? []).map((q, i) => (i === k ? { ...c, base: v } : q)),
                          })),
                          "Cut base",
                        )
                      }
                    />
                    <NumField
                      label="Height"
                      value={c.height}
                      min={0.001}
                      onCommit={(v) =>
                        edit(
                          updateElement(spec, selEl.id, (x) => ({
                            ...x,
                            cuts: (x.cuts ?? []).map((q, i) => (i === k ? { ...c, height: v } : q)),
                          })),
                          "Cut height",
                        )
                      }
                    />
                    <OutlineEditor
                      outline={c.outline}
                      onChange={(o, l) =>
                        edit(
                          updateElement(spec, selEl.id, (x) => ({
                            ...x,
                            cuts: (x.cuts ?? []).map((q, i) =>
                              i === k ? { ...c, outline: o } : q,
                            ),
                          })),
                          `Cut: ${l}`,
                        )
                      }
                    />
                  </>
                )}
                {c.type === "box" && (
                  <>
                    <PointField
                      label="Min corner"
                      axes={["x", "y", "z"]}
                      value={c.min}
                      onCommit={(v) =>
                        edit(
                          updateElement(spec, selEl.id, (x) => ({
                            ...x,
                            cuts: (x.cuts ?? []).map((q, i) =>
                              i === k ? { ...c, min: v as [number, number, number] } : q,
                            ),
                          })),
                          "Cut corner",
                        )
                      }
                    />
                    <PointField
                      label="Max corner"
                      axes={["x", "y", "z"]}
                      value={c.max}
                      onCommit={(v) =>
                        edit(
                          updateElement(spec, selEl.id, (x) => ({
                            ...x,
                            cuts: (x.cuts ?? []).map((q, i) =>
                              i === k ? { ...c, max: v as [number, number, number] } : q,
                            ),
                          })),
                          "Cut corner",
                        )
                      }
                    />
                  </>
                )}
                {c.type === "revolution" && (
                  <p className="text-[11px] text-[var(--ws-muted)]">
                    Revolved cut: change it through the chat, or remove it.
                  </p>
                )}
              </div>
            ))}
            <div className="flex gap-1">
              <button
                onClick={() =>
                  edit(
                    updateElement(spec, selEl.id, (x) => ({
                      ...x,
                      cuts: [
                        ...(x.cuts ?? []),
                        {
                          type: "extrusion",
                          outline: { shape: "circle", center: centre, radius: 0.5 },
                          base: 0,
                          height: level.height,
                        },
                      ],
                    })),
                    "Added a round cut",
                  )
                }
                className="label-tech border border-[var(--ws-border)] px-2 py-0.5 text-[9px] hover:border-[var(--ws-accent)]"
              >
                + Round cut
              </button>
              <button
                onClick={() =>
                  edit(
                    updateElement(spec, selEl.id, (x) => ({
                      ...x,
                      cuts: [
                        ...(x.cuts ?? []),
                        {
                          type: "box",
                          min: [centre[0] - 0.5, centre[1] - 0.5, 0],
                          max: [centre[0] + 0.5, centre[1] + 0.5, level.height],
                        },
                      ],
                    })),
                    "Added a box cut",
                  )
                }
                className="label-tech border border-[var(--ws-border)] px-2 py-0.5 text-[9px] hover:border-[var(--ws-accent)]"
              >
                + Box cut
              </button>
            </div>
          </>
        ) : selOpening ? (
          <>
            <div className="flex items-center">
              <h3 className="label-tech text-[9.5px] text-[var(--ws-accent)]">
                {selOpening.kind} {selOpening.id}
              </h3>
              <button
                aria-label="Delete opening"
                onClick={() => {
                  edit(deleteFormOpening(spec, selOpening.id), `Deleted ${selOpening.id}`);
                  setSel(null);
                }}
                className="ml-auto border border-[var(--ws-border)] p-1 hover:border-err"
              >
                <Trash2 size={11} />
              </button>
            </div>
            {(check.byId.get(selOpening.id) ?? []).map((m, i) => (
              <p key={i} className="text-[11px] text-err">
                {m}
              </p>
            ))}
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Host wall</span>
              <select
                value={selOpening.host}
                onChange={(e) =>
                  edit(
                    updateFormOpening(spec, selOpening.id, { host: e.target.value }),
                    "Moved to another wall",
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
              >
                {walls.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name ?? x.id}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Kind</span>
              <select
                value={selOpening.kind}
                onChange={(e) =>
                  edit(
                    updateFormOpening(spec, selOpening.id, {
                      kind: e.target.value as "door" | "window",
                    }),
                    `Made a ${e.target.value}`,
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
              >
                <option>door</option>
                <option>window</option>
              </select>
            </label>
            <NumField
              label="Along wall"
              value={selOpening.distance}
              min={0}
              onCommit={(v) =>
                edit(
                  updateFormOpening(spec, selOpening.id, { distance: v }),
                  "Moved along the wall",
                )
              }
            />
            <NumField
              label="Width"
              value={selOpening.width}
              min={0.001}
              onCommit={(v) =>
                edit(updateFormOpening(spec, selOpening.id, { width: v }), `Width ${v} m`)
              }
            />
            <NumField
              label="Height"
              value={selOpening.height}
              min={0.001}
              onCommit={(v) =>
                edit(updateFormOpening(spec, selOpening.id, { height: v }), `Height ${v} m`)
              }
            />
            <NumField
              label="Sill"
              value={selOpening.sill ?? (selOpening.kind === "window" ? 0.9 : 0)}
              min={0}
              onCommit={(v) =>
                edit(updateFormOpening(spec, selOpening.id, { sill: v }), `Sill ${v} m`)
              }
            />
            <p className="text-[10.5px] text-[var(--ws-muted)]">
              Drag it along its wall in the plan; "Along wall" is measured to its centre.
            </p>
          </>
        ) : selSpace ? (
          <>
            <div className="flex items-center">
              <h3 className="label-tech text-[9.5px] text-[var(--ws-accent)]">
                Space {selSpace.id}
              </h3>
              <button
                aria-label="Delete space"
                onClick={() => {
                  edit(deleteFormSpace(spec, selSpace.id), `Deleted ${selSpace.name}`);
                  setSel(null);
                }}
                className="ml-auto border border-[var(--ws-border)] p-1 hover:border-err"
              >
                <Trash2 size={11} />
              </button>
            </div>
            {(check.byId.get(selSpace.id) ?? []).map((m, i) => (
              <p key={i} className="text-[11px] text-err">
                {m}
              </p>
            ))}
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Name</span>
              <input
                defaultValue={selSpace.name}
                key={`s${selSpace.id}${selSpace.name}`}
                onBlur={(e) =>
                  e.target.value.trim() &&
                  e.target.value !== selSpace.name &&
                  edit(
                    updateFormSpace(spec, selSpace.id, {
                      name: e.target.value.trim().slice(0, 80),
                    }),
                    "Renamed a space",
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1.5 py-0.5 text-[11.5px]"
              />
            </label>
            <label className="flex items-center gap-1.5">
              <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Type</span>
              <select
                value={selSpace.type}
                onChange={(e) =>
                  edit(
                    updateFormSpace(spec, selSpace.id, {
                      type: e.target.value as (typeof ROOM_TYPES)[number],
                    }),
                    "Space type",
                  )
                }
                className="w-full border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
              >
                {ROOM_TYPES.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <OutlineEditor
              outline={selSpace.outline}
              onChange={(o, l) =>
                edit(updateFormSpace(spec, selSpace.id, { outline: o }), `Space: ${l}`)
              }
            />
          </>
        ) : sel?.kind === "level" ? (
          (() => {
            const l = spec.building.levels.find((x) => x.id === sel.id) ?? level;
            return (
              <>
                <div className="flex items-center">
                  <h3 className="label-tech text-[9.5px] text-[var(--ws-accent)]">Level {l.id}</h3>
                  {spec.building.levels.length > 1 && (
                    <button
                      aria-label="Delete level"
                      title="Delete this level and everything on it"
                      onClick={() => {
                        edit(deleteFormLevel(spec, l.id), `Deleted level ${l.name}`);
                        setLevelId(spec.building.levels.find((x) => x.id !== l.id)!.id);
                        setSel(null);
                      }}
                      className="ml-auto border border-[var(--ws-border)] p-1 hover:border-err"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
                <label className="flex items-center gap-1.5">
                  <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Name</span>
                  <input
                    defaultValue={l.name}
                    key={`l${l.id}${l.name}`}
                    onBlur={(e) =>
                      e.target.value.trim() &&
                      edit(
                        updateFormLevel(spec, l.id, { name: e.target.value.trim().slice(0, 80) }),
                        "Renamed a level",
                      )
                    }
                    className="w-full border border-[var(--ws-border)] bg-transparent px-1.5 py-0.5 text-[11.5px]"
                  />
                </label>
                <NumField
                  label="Elevation"
                  value={l.elevation}
                  onCommit={(v) =>
                    edit(updateFormLevel(spec, l.id, { elevation: v }), `Level elevation ${v} m`)
                  }
                />
                <NumField
                  label="Height"
                  value={l.height}
                  min={0.001}
                  onCommit={(v) =>
                    edit(updateFormLevel(spec, l.id, { height: v }), `Level height ${v} m`)
                  }
                />
                <p className="text-[10.5px] text-[var(--ws-muted)]">
                  Element heights are their own: change a wall's height in its inspector.
                </p>
              </>
            );
          })()
        ) : (
          <div className="space-y-2 text-[12px] text-[var(--ws-muted)]">
            <p>Select an element in the list or on the plan.</p>
            <ul className="list-disc space-y-1 pl-4 text-[11px]">
              <li>
                Drag an element to move it; drag the white points to reshape, the blue diamonds to
                bend arcs.
              </li>
              <li>
                Drag a circle's outer handle to change its radius; slide doors and windows along
                their wall.
              </li>
              <li>Type exact values on the right. Hold Shift while dragging for 1 mm steps.</li>
              <li>Nothing is built until you press Apply; Undo and Discard are on the bar.</li>
            </ul>
          </div>
        )}
      </aside>
    </div>
  );
}
