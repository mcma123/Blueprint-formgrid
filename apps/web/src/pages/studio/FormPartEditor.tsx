import { ArrowDown, ArrowUp, Copy, Crosshair, Trash2 } from "lucide-react";
import type { FormOutline } from "@formgrid/design-schema";
import { cn } from "../../lib/cn";
import { NumField, OutlineEditor, PathEditor, PointField } from "./formFields";

/**
 * Free-form part editor (Phase 10, ADR-018): the part's operations, in order, each with every
 * value typed. Changes are pending until Apply; the viewer shows them as a labelled preview and
 * the engine rebuilds and measures the part on Apply. Values are in the specification's units.
 */

export type Op = Record<string, unknown> & { op: string };
export type PickField = { index: number; field: "edges" | "openFaces" };

export const OP_LABEL: Record<string, string> = {
  box: "Box",
  cylinder: "Cylinder",
  sphere: "Sphere",
  cone: "Cone",
  torus: "Ring (torus)",
  extrude: "Extrude a profile",
  revolve: "Revolve a profile",
  loft: "Loft between sections",
  sweep: "Sweep a round bar",
  shell: "Shell (hollow out)",
  fillet: "Round edges (fillet)",
  chamfer: "Bevel edges (chamfer)",
};
const SOLID = new Set([
  "box",
  "cylinder",
  "sphere",
  "cone",
  "torus",
  "extrude",
  "revolve",
  "loft",
  "sweep",
]);

/** A new operation near the origin, sized in mm and scaled to the spec's units. */
export function newOp(kind: string, mmPerUnit: number): Op {
  const s = (v: number) => +(v / mmPerUnit).toFixed(6);
  const circle = (r: number): FormOutline => ({ shape: "circle", center: [0, 0], radius: s(r) });
  const ops: Record<string, Op> = {
    box: { op: "box", corner: [s(-10), s(-10), 0], size: [s(20), s(20), s(20)], mode: "add" },
    cylinder: {
      op: "cylinder",
      base: [0, 0, 0],
      axis: "Z",
      diameter: s(20),
      height: s(20),
      mode: "add",
    },
    sphere: { op: "sphere", center: [0, 0, s(10)], diameter: s(20), mode: "add" },
    cone: {
      op: "cone",
      base: [0, 0, 0],
      axis: "Z",
      diameter: s(20),
      topDiameter: 0,
      height: s(20),
      mode: "add",
    },
    torus: { op: "torus", center: [0, 0, 0], major: s(20), minor: s(4), mode: "add" },
    extrude: {
      op: "extrude",
      plane: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0] },
      profile: circle(10),
      distance: s(10),
      mode: "add",
    },
    revolve: {
      op: "revolve",
      center: [0, 0],
      profile: {
        shape: "path",
        start: [0, 0],
        segments: [
          { type: "line", to: [s(10), 0] },
          { type: "line", to: [s(10), s(20)] },
          { type: "line", to: [0, s(20)] },
          { type: "line", to: [0, 0] },
        ],
      },
      angle: 360,
      mode: "add",
    },
    loft: {
      op: "loft",
      sections: [
        { z: 0, profile: circle(10) },
        { z: s(20), profile: circle(5) },
      ],
      mode: "add",
    },
    sweep: {
      op: "sweep",
      plane: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1] },
      path: { start: [0, 0], segments: [{ type: "line", to: [0, s(30)] }] },
      diameter: s(6),
      mode: "add",
    },
    shell: { op: "shell", openFaces: [[0, 0, s(20)]], thickness: s(2) },
    fillet: { op: "fillet", edges: [[0, 0, 0]], radius: s(2) },
    chamfer: { op: "chamfer", edges: [[0, 0, 0]], distance: s(1) },
  };
  return JSON.parse(JSON.stringify(ops[kind]!)) as Op;
}

export function FormPartEditor({
  operations,
  unit,
  mmPerUnit,
  selected,
  onSelect,
  problems,
  picking,
  onPick,
  onChange,
}: {
  operations: Op[];
  unit: string;
  mmPerUnit: number;
  selected: number | null;
  onSelect: (i: number | null) => void;
  /** Validation problems keyed by operation index (−1: the whole part). */
  problems: Map<number, string[]>;
  picking: PickField | null;
  onPick: (p: PickField | null) => void;
  onChange: (ops: Op[], label: string) => void;
}) {
  const set = (i: number, patch: Record<string, unknown>, label: string) =>
    onChange(
      operations.map((o, k) => (k === i ? { ...o, ...patch } : o)),
      `step ${i + 1}: ${label}`,
    );
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= operations.length) return;
    const next = [...operations];
    [next[i], next[j]] = [next[j]!, next[i]!];
    onChange(next, `moved step ${i + 1} ${d < 0 ? "up" : "down"}`);
    onSelect(j);
  };
  const num = (i: number, k: string, label: string, v: unknown, min?: number) => (
    <NumField
      key={k}
      label={label}
      unit={unit}
      value={typeof v === "number" ? v : undefined}
      {...(min !== undefined ? { min } : {})}
      testId={`op${i}-${k}`}
      onCommit={(n) => set(i, { [k]: n }, `${label} ${n} ${unit}`)}
    />
  );
  const pt = (i: number, k: string, label: string, v: unknown, n = 3) => (
    <PointField
      key={k}
      label={label}
      unit={unit}
      axes={n === 3 ? ["x", "y", "z"] : ["x", "y"]}
      value={(v as number[]) ?? []}
      onCommit={(p) => set(i, { [k]: p }, label)}
    />
  );
  const axisSel = (i: number, o: Op) => (
    <label className="flex items-center gap-1.5">
      <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Axis</span>
      <select
        value={(o.axis as string) ?? "Z"}
        onChange={(e) => set(i, { axis: e.target.value }, `axis ${e.target.value}`)}
        className="border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
      >
        <option>X</option>
        <option>Y</option>
        <option>Z</option>
      </select>
    </label>
  );
  const plane = (i: number, o: Op) => {
    const p = (o.plane as { origin: number[]; xDir: number[]; yDir: number[] }) ?? {
      origin: [0, 0, 0],
      xDir: [1, 0, 0],
      yDir: [0, 1, 0],
    };
    const preset = JSON.stringify([p.xDir, p.yDir]);
    return (
      <div className="space-y-1">
        <label className="flex items-center gap-1.5">
          <span className="label-tech w-20 text-[9px] text-[var(--ws-muted)]">Sketch plane</span>
          <select
            value={
              preset === "[[1,0,0],[0,1,0]]"
                ? "XY"
                : preset === "[[1,0,0],[0,0,1]]"
                  ? "XZ"
                  : preset === "[[0,1,0],[0,0,1]]"
                    ? "YZ"
                    : "custom"
            }
            onChange={(e) => {
              const d = {
                XY: [
                  [1, 0, 0],
                  [0, 1, 0],
                ],
                XZ: [
                  [1, 0, 0],
                  [0, 0, 1],
                ],
                YZ: [
                  [0, 1, 0],
                  [0, 0, 1],
                ],
              }[e.target.value as "XY"];
              if (d) set(i, { plane: { ...p, xDir: d[0], yDir: d[1] } }, `plane ${e.target.value}`);
            }}
            className="border border-[var(--ws-border)] bg-transparent px-1 text-[11.5px]"
          >
            <option value="XY">XY (extrudes up +Z)</option>
            <option value="XZ">XZ (extrudes along −Y)</option>
            <option value="YZ">YZ (extrudes along +X)</option>
            <option value="custom" disabled>
              custom
            </option>
          </select>
        </label>
        <PointField
          label="Plane origin"
          unit={unit}
          axes={["x", "y", "z"]}
          value={p.origin}
          onCommit={(v) => set(i, { plane: { ...p, origin: v } }, "plane origin")}
        />
      </div>
    );
  };
  const points = (i: number, o: Op, field: "edges" | "openFaces", label: string) => {
    const list = (o[field] as number[][]) ?? [];
    const active = picking?.index === i && picking.field === field;
    return (
      <div className="space-y-1">
        <p className="label-tech text-[9px] text-[var(--ws-muted)]">{label}</p>
        {list.map((p, k) => (
          <div key={k} className="flex items-end gap-1">
            <div className="flex-1">
              <PointField
                label={`Point ${k + 1}`}
                unit={unit}
                axes={["x", "y", "z"]}
                value={p}
                onCommit={(v) =>
                  set(i, { [field]: list.map((q, j) => (j === k ? v : q)) }, `${label} ${k + 1}`)
                }
              />
            </div>
            {list.length > 1 && (
              <button
                aria-label={`Remove point ${k + 1}`}
                onClick={() =>
                  set(i, { [field]: list.filter((_, j) => j !== k) }, "removed a point")
                }
                className="mb-0.5 p-0.5"
              >
                <Trash2 size={11} />
              </button>
            )}
          </div>
        ))}
        <button
          data-testid={`op${i}-pick`}
          onClick={() => onPick(active ? null : { index: i, field })}
          className={cn(
            "label-tech flex items-center gap-1 border px-2 py-0.5 text-[9px]",
            active
              ? "border-[var(--ws-accent)] text-[var(--ws-accent)]"
              : "border-[var(--ws-border)]",
          )}
        >
          <Crosshair size={11} />{" "}
          {active ? "Click the model… (Esc to stop)" : "Pick a point on the model"}
        </button>
      </div>
    );
  };

  const body = (i: number, o: Op) => {
    switch (o.op) {
      case "box":
        return [pt(i, "corner", "Corner", o.corner), pt(i, "size", "Size (l, w, h)", o.size)];
      case "cylinder":
        return [
          pt(i, "base", "Base centre", o.base),
          axisSel(i, o),
          num(i, "diameter", "Diameter", o.diameter, 0),
          num(i, "height", "Height", o.height, 0),
        ];
      case "sphere":
        return [pt(i, "center", "Centre", o.center), num(i, "diameter", "Diameter", o.diameter, 0)];
      case "cone":
        return [
          pt(i, "base", "Base centre", o.base),
          axisSel(i, o),
          num(i, "diameter", "Base Ø", o.diameter, 0),
          num(i, "topDiameter", "Top Ø", o.topDiameter ?? 0, 0),
          num(i, "height", "Height", o.height, 0),
        ];
      case "torus":
        return [
          pt(i, "center", "Centre", o.center),
          num(i, "major", "Ring radius", o.major, 0),
          num(i, "minor", "Tube radius", o.minor, 0),
        ];
      case "extrude":
        return [
          plane(i, o),
          num(i, "distance", "Distance", o.distance, 0),
          num(i, "taper", "Taper (°)", o.taper ?? 0),
          <p key="pl" className="label-tech text-[9px] text-[var(--ws-muted)]">
            Profile (on the plane)
          </p>,
          <OutlineEditor
            key="pr"
            unit={unit}
            axes={["u", "v"]}
            outline={o.profile as FormOutline}
            onChange={(p, l) => set(i, { profile: p }, `profile: ${l}`)}
          />,
        ];
      case "revolve":
        return [
          pt(i, "center", "Axis at (x, y)", o.center ?? [0, 0], 2),
          num(i, "angle", "Angle (°)", o.angle ?? 360, 0),
          <p key="pl" className="label-tech text-[9px] text-[var(--ws-muted)]">
            Profile (r = radius, z = height)
          </p>,
          <OutlineEditor
            key="pr"
            unit={unit}
            axes={["r", "z"]}
            outline={o.profile as FormOutline}
            onChange={(p, l) => set(i, { profile: p }, `profile: ${l}`)}
          />,
        ];
      case "loft": {
        const secs = o.sections as { z: number; profile: FormOutline }[];
        return [
          ...secs.map((s, k) => (
            <div key={k} className="space-y-1 border-l-2 border-[var(--ws-border)] pl-2">
              <NumField
                label={`Section ${k + 1} z`}
                unit={unit}
                value={s.z}
                onCommit={(z) =>
                  set(
                    i,
                    { sections: secs.map((t, j) => (j === k ? { ...t, z } : t)) },
                    `section ${k + 1} height`,
                  )
                }
              />
              <OutlineEditor
                unit={unit}
                outline={s.profile}
                onChange={(p, l) =>
                  set(
                    i,
                    { sections: secs.map((t, j) => (j === k ? { ...t, profile: p } : t)) },
                    `section ${k + 1}: ${l}`,
                  )
                }
              />
            </div>
          )),
          secs.length < 12 ? (
            <button
              key="add"
              onClick={() =>
                set(
                  i,
                  {
                    sections: [
                      ...secs,
                      { ...secs[secs.length - 1]!, z: secs[secs.length - 1]!.z + 10 / mmPerUnit },
                    ],
                  },
                  "added a section",
                )
              }
              className="label-tech border border-[var(--ws-border)] px-2 py-0.5 text-[9px]"
            >
              + Section
            </button>
          ) : null,
        ];
      }
      case "sweep":
        return [
          plane(i, o),
          num(i, "diameter", "Bar Ø", o.diameter, 0),
          <PathEditor
            key="path"
            unit={unit}
            axes={["u", "v"]}
            path={o.path as never}
            onChange={(p, l) => set(i, { path: p }, `path: ${l}`)}
          />,
        ];
      case "shell":
        return [
          num(i, "thickness", "Wall", o.thickness, 0),
          points(i, o, "openFaces", "Open faces (a point on each)"),
        ];
      case "fillet":
        return [
          num(i, "radius", "Radius", o.radius, 0),
          points(i, o, "edges", "Edges (a point on each)"),
        ];
      case "chamfer":
        return [
          num(i, "distance", "Distance", o.distance, 0),
          points(i, o, "edges", "Edges (a point on each)"),
        ];
      default:
        return [<p key="x">Unknown step.</p>];
    }
  };

  return (
    <div
      className="w-80 space-y-2 border border-[var(--ws-border)] bg-[var(--ws-panel)] p-2 text-[12px] shadow-lg"
      data-testid="form-part-editor"
    >
      <div className="flex items-center gap-2">
        <h3 className="label-tech text-[9.5px] text-[var(--ws-accent)]">
          Free-form part · {operations.length} steps
        </h3>
        <select
          data-testid="op-add"
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            onChange(
              [...operations, newOp(e.target.value, mmPerUnit)],
              `added ${OP_LABEL[e.target.value]}`,
            );
            onSelect(operations.length);
          }}
          className="ml-auto border border-[var(--ws-border)] bg-transparent px-1 text-[11px]"
        >
          <option value="">+ Add step…</option>
          {Object.entries(OP_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {(problems.get(-1) ?? []).map((m, k) => (
        <p key={k} className="text-[11px] text-err">
          {m}
        </p>
      ))}
      <ol className="max-h-[58vh] space-y-1.5 overflow-auto pr-1">
        {operations.map((o, i) => {
          const open = selected === i;
          const bad = problems.get(i);
          return (
            <li
              key={i}
              className={cn(
                "border",
                open ? "border-[var(--ws-accent)]" : "border-[var(--ws-border)]",
                bad && "border-err",
              )}
            >
              <div className="flex items-center gap-1 px-1.5 py-1">
                <button
                  data-testid={`op${i}`}
                  onClick={() => onSelect(open ? null : i)}
                  className="min-w-0 flex-1 truncate text-left"
                >
                  <span className="data text-[10px] text-[var(--ws-muted)]">{i + 1}.</span>{" "}
                  {OP_LABEL[o.op] ?? o.op}
                </button>
                {SOLID.has(o.op) && i > 0 && (
                  <select
                    aria-label="Mode"
                    value={(o.mode as string) ?? "add"}
                    onChange={(e) => set(i, { mode: e.target.value }, e.target.value)}
                    className={cn(
                      "border bg-transparent px-0.5 text-[10.5px]",
                      o.mode === "cut" ? "border-err text-err" : "border-[var(--ws-border)]",
                    )}
                  >
                    <option value="add">add</option>
                    <option value="cut">cut</option>
                    <option value="intersect">intersect</option>
                  </select>
                )}
                <button aria-label="Move up" onClick={() => move(i, -1)} className="p-0.5">
                  <ArrowUp size={11} />
                </button>
                <button aria-label="Move down" onClick={() => move(i, 1)} className="p-0.5">
                  <ArrowDown size={11} />
                </button>
                <button
                  aria-label="Duplicate step"
                  onClick={() =>
                    onChange(
                      [
                        ...operations.slice(0, i + 1),
                        JSON.parse(JSON.stringify(o)) as Op,
                        ...operations.slice(i + 1),
                      ],
                      `duplicated step ${i + 1}`,
                    )
                  }
                  className="p-0.5"
                >
                  <Copy size={11} />
                </button>
                {operations.length > 1 && (
                  <button
                    aria-label="Delete step"
                    onClick={() => {
                      onChange(
                        operations.filter((_, k) => k !== i),
                        `deleted step ${i + 1}`,
                      );
                      onSelect(null);
                    }}
                    className="p-0.5 hover:text-err"
                  >
                    <Trash2 size={11} />
                  </button>
                )}
              </div>
              {bad?.map((m, k) => (
                <p key={k} className="px-1.5 text-[11px] text-err">
                  {m}
                </p>
              ))}
              {open && (
                <div className="space-y-1.5 border-t border-[var(--ws-border)] p-1.5">
                  {body(i, o)}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p className="text-[10.5px] text-[var(--ws-muted)]">
        Steps run in order and build one solid: the first creates it, later ones add, cut or
        intersect. Select a step to see it in the view and drag it with the arrows. Units: {unit}.
      </p>
    </div>
  );
}
