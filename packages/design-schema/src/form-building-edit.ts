import {
  parseFormBuilding,
  pathLength,
  wallCorners,
  type FormBuildingSpecification,
  type FormElement,
  type FormGeometry,
  type FormOutline,
  type FormPath,
  type Pt,
} from "./building-form.js";

/**
 * Manual editing of free-form buildings (Phase 10, ADR-018). Pure operations on a 2.0 spec
 * (metres): each returns a new spec and never mutates its input. The editor validates the result
 * with `validateFormEdit` (the backend's own parser) before anything can be applied.
 */

type Spec = FormBuildingSpecification;
type Building = Spec["building"];
export type FormOpening = Building["openings"][number];
export type FormSpace = Building["spaces"][number];
export type FormLevel = Building["levels"][number];

const copy = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const r9 = (n: number) => Math.round(n * 1e9) / 1e9;
const add = (p: Pt, dx: number, dy: number): Pt => [r9(p[0] + dx), r9(p[1] + dy)];

/** Every id used anywhere in the building. */
export function formIds(spec: Spec): Set<string> {
  const b = spec.building;
  return new Set([
    ...b.levels.map((x) => x.id),
    ...b.elements.map((x) => x.id),
    ...b.spaces.map((x) => x.id),
    ...b.openings.map((x) => x.id),
    ...b.stairs.map((x) => x.id),
  ]);
}

export function uniqueFormId(spec: Spec, prefix: string, extra: Set<string> = new Set()): string {
  const used = formIds(spec);
  for (let n = 1; ; n++)
    if (!used.has(`${prefix}${n}`) && !extra.has(`${prefix}${n}`)) return `${prefix}${n}`;
}

// --- geometry transforms --------------------------------------------------------------

function movePath<T extends { start: Pt; segments: FormPath["segments"] }>(
  p: T,
  dx: number,
  dy: number,
): T {
  return {
    ...p,
    start: add(p.start, dx, dy),
    segments: p.segments.map((s) =>
      s.type === "line"
        ? { ...s, to: add(s.to, dx, dy) }
        : { ...s, through: add(s.through, dx, dy), to: add(s.to, dx, dy) },
    ),
  };
}

export function moveOutline(o: FormOutline, dx: number, dy: number): FormOutline {
  return o.shape === "circle" ? { ...o, center: add(o.center, dx, dy) } : movePath(o, dx, dy);
}

/** Move geometry in plan (revolution and dome profiles are radial, so only their centre moves). */
export function moveGeometry<G extends FormGeometry>(g: G, dx: number, dy: number): G {
  switch (g.type) {
    case "wall":
      return { ...g, path: movePath(g.path, dx, dy) };
    case "extrusion":
      return {
        ...g,
        outline: moveOutline(g.outline, dx, dy),
        ...(g.holes ? { holes: g.holes.map((h) => moveOutline(h, dx, dy)) } : {}),
      };
    case "box":
      return {
        ...g,
        min: [r9(g.min[0] + dx), r9(g.min[1] + dy), g.min[2]],
        max: [r9(g.max[0] + dx), r9(g.max[1] + dy), g.max[2]],
      };
    case "revolution":
    case "dome":
      return { ...g, center: add(g.center, dx, dy) };
    case "loft":
      return {
        ...g,
        sections: g.sections.map((s) => ({ ...s, outline: moveOutline(s.outline, dx, dy) })),
      };
  }
}

function moveElementGeometry(el: FormElement, dx: number, dy: number): FormElement {
  return {
    ...el,
    geometry: moveGeometry(el.geometry, dx, dy),
    ...(el.cuts ? { cuts: el.cuts.map((c) => moveGeometry(c, dx, dy)) } : {}),
  };
}

// --- element operations ---------------------------------------------------------------

const findEl = (spec: Spec, id: string) => {
  const i = spec.building.elements.findIndex((e) => e.id === id);
  if (i < 0) throw new RangeError(`no element ${id}`);
  return i;
};

/** Replace one element with `fn(element)` (the id is kept). */
export function updateElement(spec: Spec, id: string, fn: (el: FormElement) => FormElement): Spec {
  const s = copy(spec);
  const i = findEl(s, id);
  s.building.elements[i] = { ...fn(s.building.elements[i]!), id };
  return s;
}

export function moveElement(spec: Spec, id: string, dx: number, dy: number): Spec {
  return updateElement(spec, id, (el) => moveElementGeometry(el, dx, dy));
}

/** Copy an element (and the openings it hosts), shifted by (dx, dy), with new ids. */
export function duplicateElement(
  spec: Spec,
  id: string,
  dx = 1,
  dy = 1,
): { spec: Spec; id: string } {
  const s = copy(spec);
  const el = s.building.elements[findEl(s, id)]!;
  const newId = uniqueFormId(s, el.id.replace(/\d+$/, "") || "E");
  s.building.elements.push({
    ...moveElementGeometry(copy(el), dx, dy),
    id: newId,
    ...(el.name ? { name: `${el.name} copy` } : {}),
  });
  const taken = new Set<string>();
  for (const o of spec.building.openings.filter((x) => x.host === id)) {
    const oid = uniqueFormId(s, o.kind === "door" ? "D" : "W", taken);
    taken.add(oid);
    s.building.openings.push({ ...copy(o), id: oid, host: newId });
  }
  return { spec: s, id: newId };
}

/** Delete an element and the openings it hosts. */
export function deleteElement(spec: Spec, id: string): Spec {
  const s = copy(spec);
  s.building.elements = s.building.elements.filter((e) => e.id !== id);
  s.building.openings = s.building.openings.filter((o) => o.host !== id);
  return s;
}

/** Point `index` of a path: 0 is the start, k is the end of segment k − 1. */
export function setPathPoint<P extends { start: Pt; segments: FormPath["segments"] }>(
  p: P,
  index: number,
  pt: Pt,
): P {
  const q = copy(p);
  if (index === 0) q.start = pt;
  else q.segments[index - 1]!.to = pt;
  return q;
}

export function setArcThrough<P extends { start: Pt; segments: FormPath["segments"] }>(
  p: P,
  seg: number,
  pt: Pt,
): P {
  const q = copy(p);
  const s = q.segments[seg];
  if (s?.type === "arc") s.through = pt;
  return q;
}

/** Turn a straight segment into an arc bulging by 1/6 of its chord (to the left), or back. */
export function toggleSegment<P extends { start: Pt; segments: FormPath["segments"] }>(
  p: P,
  seg: number,
): P {
  const q = copy(p);
  const from = seg === 0 ? q.start : q.segments[seg - 1]!.to;
  const s = q.segments[seg]!;
  if (s.type === "arc") q.segments[seg] = { type: "line", to: s.to };
  else {
    const [mx, my] = [(from[0] + s.to[0]) / 2, (from[1] + s.to[1]) / 2];
    const [dx, dy] = [s.to[0] - from[0], s.to[1] - from[1]];
    q.segments[seg] = { type: "arc", through: [r9(mx - dy / 6), r9(my + dx / 6)], to: s.to };
  }
  return q;
}

/** Insert a point in the middle of segment `seg` (splitting it into two lines). */
export function splitSegment<P extends { start: Pt; segments: FormPath["segments"] }>(
  p: P,
  seg: number,
): P {
  const q = copy(p);
  const from = seg === 0 ? q.start : q.segments[seg - 1]!.to;
  const s = q.segments[seg]!;
  const mid: Pt =
    s.type === "arc" ? s.through : [r9((from[0] + s.to[0]) / 2), r9((from[1] + s.to[1]) / 2)];
  q.segments.splice(seg, 1, { type: "line", to: mid }, { type: "line", to: s.to });
  return q;
}

/** Remove the point at the end of segment `seg` (merging it with the next one). */
export function removePathPoint<P extends { start: Pt; segments: FormPath["segments"] }>(
  p: P,
  seg: number,
): P {
  const q = copy(p);
  if (q.segments.length <= 1) return q;
  const next = q.segments[seg + 1];
  if (!next) q.segments.splice(seg, 1);
  else q.segments.splice(seg, 2, { ...next });
  return q;
}

// --- templates ------------------------------------------------------------------------

export const FORM_TEMPLATES = [
  { id: "wall", label: "Straight wall" },
  { id: "curvedWall", label: "Curved wall" },
  { id: "ringWall", label: "Round (ring) wall" },
  { id: "slabRect", label: "Rectangular slab" },
  { id: "slabRound", label: "Round slab" },
  { id: "column", label: "Column" },
  { id: "dome", label: "Dome" },
  { id: "drum", label: "Drum (revolved wall)" },
  { id: "box", label: "Box" },
  { id: "loft", label: "Tapering tower (loft)" },
] as const;
export type FormTemplateId = (typeof FORM_TEMPLATES)[number]["id"];

const circlePath = (c: Pt, r: number): FormPath => ({
  start: [c[0] + r, c[1]],
  segments: [
    { type: "arc", through: [c[0], c[1] + r], to: [c[0] - r, c[1]] },
    { type: "arc", through: [c[0], c[1] - r], to: [c[0] + r, c[1]] },
  ],
});
const rectOutline = (x: number, y: number, w: number, d: number): FormOutline => ({
  shape: "path",
  start: [x, y],
  segments: [
    { type: "line", to: [x + w, y] },
    { type: "line", to: [x + w, y + d] },
    { type: "line", to: [x, y + d] },
    { type: "line", to: [x, y] },
  ],
});

/** A new element from a template, centred near `at` on `level`. */
export function addFromTemplate(
  spec: Spec,
  template: FormTemplateId,
  level: string,
  at: Pt = [0, 0],
): { spec: Spec; id: string } {
  const s = copy(spec);
  const lv = s.building.levels.find((l) => l.id === level) ?? s.building.levels[0]!;
  const h = lv.height;
  const [x, y] = at;
  const label = FORM_TEMPLATES.find((t) => t.id === template)!.label;
  const make = (
    role: FormElement["role"],
    geometry: FormGeometry,
    prefix: string,
  ): FormElement => ({
    id: uniqueFormId(s, prefix),
    name: label,
    role,
    level: lv.id,
    geometry,
  });
  const el: FormElement = {
    wall: () =>
      make(
        "wall",
        {
          type: "wall",
          path: { start: [x - 2, y], segments: [{ type: "line", to: [x + 2, y] }] },
          thickness: 0.3,
          height: h,
          base: 0,
        },
        "W",
      ),
    curvedWall: () =>
      make(
        "wall",
        {
          type: "wall",
          path: {
            start: [x - 2, y],
            segments: [{ type: "arc", through: [x, y + 1], to: [x + 2, y] }],
          },
          thickness: 0.3,
          height: h,
          base: 0,
        },
        "W",
      ),
    ringWall: () =>
      make(
        "wall",
        { type: "wall", path: circlePath([x, y], 3), thickness: 0.3, height: h, base: 0 },
        "W",
      ),
    slabRect: () =>
      make(
        "slab",
        { type: "extrusion", outline: rectOutline(x - 3, y - 2, 6, 4), base: -0.2, height: 0.2 },
        "S",
      ),
    slabRound: () =>
      make(
        "slab",
        {
          type: "extrusion",
          outline: { shape: "circle", center: [x, y], radius: 3 },
          base: -0.2,
          height: 0.2,
        },
        "S",
      ),
    column: () =>
      make(
        "column",
        {
          type: "extrusion",
          outline: { shape: "circle", center: [x, y], radius: 0.2 },
          base: 0,
          height: h,
        },
        "C",
      ),
    dome: () =>
      make(
        "roof",
        { type: "dome", center: [x, y], base: h, radius: 3, rise: 3, thickness: 0.15 },
        "R",
      ),
    drum: () =>
      make(
        "wall",
        {
          type: "revolution",
          center: [x, y],
          base: 0,
          angle: 360,
          startAngle: 0,
          profile: rectOutline(2.85, 0, 0.3, h),
        },
        "W",
      ),
    box: () => make("proxy", { type: "box", min: [x - 1, y - 1, 0], max: [x + 1, y + 1, 1] }, "B"),
    loft: () =>
      make(
        "proxy",
        {
          type: "loft",
          sections: [
            { z: 0, outline: { shape: "circle", center: [x, y], radius: 2 } },
            { z: 3 * h, outline: { shape: "circle", center: [x, y], radius: 1 } },
          ],
        },
        "T",
      ),
  }[template]();
  s.building.elements.push(el);
  return { spec: s, id: el.id };
}

// --- openings, spaces, levels ---------------------------------------------------------

export function addFormOpening(
  spec: Spec,
  host: string,
  kind: "door" | "window",
): { spec: Spec; id: string } {
  const s = copy(spec);
  const w = s.building.elements.find((e) => e.id === host);
  if (!w || w.geometry.type !== "wall") throw new RangeError("openings go in walls");
  // In the middle of the wall's longest straight or curved piece (never across a corner).
  const path = w.geometry.path;
  const corners = [0, ...wallCorners(path), pathLength(path)];
  let best = 0;
  for (let i = 1; i < corners.length; i++)
    if (corners[i]! - corners[i - 1]! > corners[best + 1]! - corners[best]!) best = i - 1;
  const len = corners[best + 1]! - corners[best]!;
  const mid = (corners[best]! + corners[best + 1]!) / 2;
  const width = Math.min(kind === "door" ? 0.9 : 1.2, Math.max(0.1, len - 0.1));
  const id = uniqueFormId(s, kind === "door" ? "D" : "O");
  s.building.openings.push({
    id,
    kind,
    host,
    distance: r9(mid),
    width,
    height: Math.min(
      kind === "door" ? 2.1 : 1.2,
      w.geometry.height - (kind === "door" ? 0 : 0.9) - 0.05,
    ),
    ...(kind === "window" ? { sill: 0.9 } : {}),
  });
  return { spec: s, id };
}

export function updateFormOpening(spec: Spec, id: string, patch: Partial<FormOpening>): Spec {
  const s = copy(spec);
  s.building.openings = s.building.openings.map((o) => (o.id === id ? { ...o, ...patch, id } : o));
  return s;
}

export function deleteFormOpening(spec: Spec, id: string): Spec {
  const s = copy(spec);
  s.building.openings = s.building.openings.filter((o) => o.id !== id);
  return s;
}

export function addFormSpace(
  spec: Spec,
  level: string,
  at: Pt = [0, 0],
): { spec: Spec; id: string } {
  const s = copy(spec);
  const id = uniqueFormId(s, "SP");
  s.building.spaces.push({
    id,
    name: "New room",
    type: "other",
    level,
    outline: { shape: "circle", center: at, radius: 2 },
  });
  return { spec: s, id };
}

export function updateFormSpace(spec: Spec, id: string, patch: Partial<FormSpace>): Spec {
  const s = copy(spec);
  s.building.spaces = s.building.spaces.map((x) => (x.id === id ? { ...x, ...patch, id } : x));
  return s;
}

export function deleteFormSpace(spec: Spec, id: string): Spec {
  const s = copy(spec);
  s.building.spaces = s.building.spaces.filter((x) => x.id !== id);
  return s;
}

export function updateFormLevel(spec: Spec, id: string, patch: Partial<FormLevel>): Spec {
  const s = copy(spec);
  s.building.levels = s.building.levels.map((l) => (l.id === id ? { ...l, ...patch, id } : l));
  return s;
}

/** A new level on top of the highest one. */
export function addFormLevel(spec: Spec): { spec: Spec; id: string } {
  const s = copy(spec);
  const top = s.building.levels.reduce((a, l) =>
    l.elevation + l.height > a.elevation + a.height ? l : a,
  );
  const id = uniqueFormId(s, "L");
  s.building.levels.push({
    id,
    name: `Level ${s.building.levels.length + 1}`,
    elevation: r9(top.elevation + top.height),
    height: top.height,
  });
  return { spec: s, id };
}

/** Delete a level, with everything on it. Refused for the last level. */
export function deleteFormLevel(spec: Spec, id: string): Spec {
  if (spec.building.levels.length <= 1) return spec;
  let s = copy(spec);
  for (const el of s.building.elements.filter((e) => e.level === id)) s = deleteElement(s, el.id);
  s.building.levels = s.building.levels.filter((l) => l.id !== id);
  s.building.spaces = s.building.spaces.filter((x) => x.level !== id);
  s.building.stairs = s.building.stairs.filter((x) => x.from !== id && x.to !== id);
  return s;
}

// --- validation and summaries ---------------------------------------------------------

export interface FormEditCheck {
  ok: boolean;
  issues: string[];
  /** Problems per element, opening, space or level id. */
  byId: Map<string, string[]>;
}

/** The backend's own parser, with each issue mapped to the item it belongs to. */
export function validateFormEdit(spec: unknown): FormEditCheck {
  const r = parseFormBuilding(spec);
  if (r.ok) return { ok: true, issues: [], byId: new Map() };
  const s = spec as Spec;
  const byId = new Map<string, string[]>();
  const issues: string[] = [];
  for (const i of r.issues) {
    const m = /^building\.(elements|openings|spaces|levels|stairs)\.(\d+)/.exec(i.path);
    const list = m ? (s.building?.[m[1] as "elements"] as { id: string }[] | undefined) : undefined;
    const id = m && list ? list[Number(m[2])]?.id : undefined;
    const where = i.path.replace(/^building\.\w+\.\d+\.?/, "");
    const msg = `${where ? `${where}: ` : ""}${i.message}`;
    if (id) byId.set(id, [...(byId.get(id) ?? []), msg]);
    issues.push(id ? `${id}: ${msg}` : `${i.path}: ${i.message}`);
  }
  return { ok: false, issues, byId };
}

/** What changed between two versions, in words, for the revision's requirements. */
export function describeFormChanges(before: Spec, after: Spec): string {
  const parts: string[] = [];
  const lists = ["levels", "elements", "spaces", "openings", "stairs"] as const;
  for (const k of lists) {
    const a = new Map(
      (before.building[k] as { id: string }[]).map((x) => [x.id, JSON.stringify(x)]),
    );
    const b = new Map(
      (after.building[k] as { id: string }[]).map((x) => [x.id, JSON.stringify(x)]),
    );
    const added = [...b.keys()].filter((id) => !a.has(id));
    const removed = [...a.keys()].filter((id) => !b.has(id));
    const changed = [...b.keys()].filter((id) => a.has(id) && a.get(id) !== b.get(id));
    if (added.length) parts.push(`added ${k} ${added.join(", ")}`);
    if (removed.length) parts.push(`removed ${k} ${removed.join(", ")}`);
    if (changed.length) parts.push(`changed ${k} ${changed.join(", ")}`);
  }
  return parts.join("; ") || "no change";
}
