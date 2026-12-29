import { z } from "zod";
import {
  parseBuildingSpecification as parseBuildingSpecificationV1,
  ROOM_TYPES,
  SIDES,
} from "./building.js";

/**
 * Free-form building specification (schemaVersion "2.0", Phase 9, ADR-017).
 *
 * The author (agent or user) places every element: walls along straight or curved
 * centrelines, extruded outlines, revolved profiles (domes, drums, cones, concave shells),
 * lofts through horizontal sections, and cuts. Nothing is laid out by rule. The BIM worker
 * (apps/bim-worker/src/formgrid_bim/form_build.py) turns each element into one IFC element
 * with the official IfcOpenShell API.
 *
 * Conventions: lengths in METRES; +x east, +y north, +z up; an element's z values (base,
 * section heights, profile z) are relative to its level's elevation. Arcs are three-point:
 * from the previous point, through `through`, to `to`.
 */

export const FORM_ROLES = [
  "wall",
  "slab",
  "roof",
  "column",
  "beam",
  "member",
  "plate",
  "covering",
  "railing",
  "proxy",
] as const;
export type FormRole = (typeof FORM_ROLES)[number];

const LIMIT_M = 2000;
const id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, "ids start with a letter and use letters, digits, _ or -");
const coord = z
  .number()
  .refine(Number.isFinite, "must be finite")
  .refine((n) => Math.abs(n) <= LIMIT_M, `must be within ±${LIMIT_M} m`);
const pos = coord.refine((n) => n > 0, "must be greater than zero");
const nonneg = coord.refine((n) => n >= 0, "must not be negative");
const pt = z.tuple([coord, coord]);
export type Pt = [number, number];

const segmentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("line"), to: pt }),
  z.object({ type: z.literal("arc"), through: pt, to: pt }),
]);
export const pathSchema = z.object({ start: pt, segments: z.array(segmentSchema).min(1).max(200) });
export type FormPath = z.infer<typeof pathSchema>;

export const outlineSchema = z.discriminatedUnion("shape", [
  z.object({ shape: z.literal("circle"), center: pt, radius: pos }),
  z.object({
    shape: z.literal("path"),
    start: pt,
    segments: z.array(segmentSchema).min(2).max(200),
  }),
]);
export type FormOutline = z.infer<typeof outlineSchema>;

const extrusionSchema = z.object({
  type: z.literal("extrusion"),
  outline: outlineSchema,
  holes: z.array(outlineSchema).max(20).optional(),
  base: coord.default(0),
  height: pos,
});
const boxSchema = z.object({
  type: z.literal("box"),
  min: z.tuple([coord, coord, coord]),
  max: z.tuple([coord, coord, coord]),
});
const revolutionSchema = z.object({
  type: z.literal("revolution"),
  center: pt,
  base: coord.default(0),
  /** Closed outline in the (radius, z) half-plane; radius >= 0. */
  profile: outlineSchema,
  angle: pos.refine((a) => a <= 360, "at most 360°").default(360),
  startAngle: coord.default(0),
});
const domeSchema = z.object({
  type: z.literal("dome"),
  center: pt,
  base: coord.default(0),
  /** Outside radius at the base. */
  radius: pos,
  /** Height of the crown above the base; equal to radius for a hemisphere. */
  rise: pos.optional(),
  thickness: pos,
});
const loftSchema = z.object({
  type: z.literal("loft"),
  sections: z
    .array(z.object({ z: coord, outline: outlineSchema }))
    .min(2)
    .max(20),
});
const wallSchema = z.object({
  type: z.literal("wall"),
  path: pathSchema,
  thickness: pos,
  height: pos,
  base: coord.default(0),
});

export const cutSchema = z.discriminatedUnion("type", [
  extrusionSchema,
  boxSchema,
  revolutionSchema,
]);
export const formGeometrySchema = z.discriminatedUnion("type", [
  wallSchema,
  extrusionSchema,
  boxSchema,
  revolutionSchema,
  domeSchema,
  loftSchema,
]);
export type FormGeometry = z.infer<typeof formGeometrySchema>;

export const formElementSchema = z.object({
  id,
  name: z.string().min(1).max(120).optional(),
  role: z.enum(FORM_ROLES),
  level: id,
  material: z.string().min(1).max(80).optional(),
  geometry: formGeometrySchema,
  cuts: z.array(cutSchema).max(20).optional(),
});
export type FormElement = z.infer<typeof formElementSchema>;

const baseFormBuildingSchema = z.object({
  schemaVersion: z.literal("2.0"),
  projectType: z.literal("architectural"),
  name: z.string().min(1).max(120),
  units: z.literal("m").default("m"),
  site: z.object({ name: z.string().min(1).max(120) }).optional(),
  building: z.object({
    name: z.string().min(1).max(120).optional(),
    levels: z
      .array(
        z.object({ id, name: z.string().min(1).max(80), elevation: coord.default(0), height: pos }),
      )
      .min(1)
      .max(40),
    elements: z.array(formElementSchema).min(1).max(400),
    spaces: z
      .array(
        z.object({
          id,
          name: z.string().min(1).max(80),
          type: z.enum(ROOM_TYPES).default("other"),
          level: id,
          outline: outlineSchema,
          /** Voids inside the room (a stair opening, a light well). */
          holes: z.array(outlineSchema).max(20).optional(),
          height: pos.optional(),
        }),
      )
      .max(200)
      .default([]),
    openings: z
      .array(
        z.object({
          id,
          kind: z.enum(["door", "window"]),
          /** A wall element. */
          host: id,
          /** Along the wall's centreline from its start to the opening's CENTRE. */
          distance: nonneg,
          width: pos,
          height: pos,
          sill: nonneg.optional(),
        }),
      )
      .max(400)
      .default([]),
    stairs: z
      .array(
        z.object({
          id,
          from: id,
          to: id,
          x: coord,
          y: coord,
          width: pos,
          length: pos,
          direction: z.enum(SIDES),
        }),
      )
      .max(20)
      .default([]),
  }),
  requirements: z.array(z.string().max(500)).max(50).default([]),
  assumptions: z.array(z.string().max(500)).max(50).default([]),
  unresolvedQuestions: z
    .array(z.object({ question: z.string().max(500), blocking: z.boolean().default(false) }))
    .max(20)
    .default([]),
});

// --- plane geometry (mirrors form_geom.py) -------------------------------------------

export interface Arc {
  cx: number;
  cy: number;
  r: number;
  a0: number;
  sweep: number;
}

/** Circle through three points; null when they are (nearly) collinear. */
export function arc3(p0: Pt, p1: Pt, p2: Pt): Arc | null {
  const [ax, ay] = p0;
  const [bx, by] = p1;
  const [cx, cy] = p2;
  const d = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  const scale = Math.max(Math.hypot(bx - ax, by - ay), Math.hypot(cx - ax, cy - ay), 1e-9);
  if (Math.abs(d) < 1e-9 * scale * scale) return null;
  const ux =
    ((ax * ax + ay * ay) * (by - cy) +
      (bx * bx + by * by) * (cy - ay) +
      (cx * cx + cy * cy) * (ay - by)) /
    d;
  const uy =
    ((ax * ax + ay * ay) * (cx - bx) +
      (bx * bx + by * by) * (ax - cx) +
      (cx * cx + cy * cy) * (bx - ax)) /
    d;
  const r = Math.hypot(ax - ux, ay - uy);
  const a0 = Math.atan2(ay - uy, ax - ux);
  const a1 = Math.atan2(by - uy, bx - ux);
  const a2 = Math.atan2(cy - uy, cx - ux);
  const two = 2 * Math.PI;
  const fwd = (a: number, b: number) => (((b - a) % two) + two) % two;
  const ccw = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0;
  let sweep: number;
  if (ccw) {
    sweep = fwd(a0, a2);
    if (fwd(a0, a1) > sweep) sweep -= two;
  } else {
    sweep = -fwd(a2, a0);
    if (fwd(a1, a0) > -sweep) sweep += two;
  }
  return { cx: ux, cy: uy, r, a0, sweep };
}

function arcSteps(r: number, sweep: number, tol: number): number {
  if (r <= tol) return 2;
  const step = 2 * Math.acos(Math.max(-1, 1 - tol / r));
  return Math.max(2, Math.min(720, Math.ceil(Math.abs(sweep) / Math.max(step, 1e-6))));
}

type Segs = { start: Pt; segments: z.infer<typeof segmentSchema>[] };

/** Points along a path; arcs flattened within `tol` metres. Throws on a collinear arc. */
export function flattenPath(p: Segs, tol = 0.002): Pt[] {
  const pts: Pt[] = [[p.start[0], p.start[1]]];
  for (const s of p.segments) {
    const prev = pts[pts.length - 1]!;
    if (s.type === "line") {
      pts.push([s.to[0], s.to[1]]);
      continue;
    }
    const a = arc3(prev, s.through, s.to);
    if (!a) throw new RangeError(`arc to (${s.to.join(", ")}): its three points are collinear`);
    const n = arcSteps(a.r, a.sweep, tol);
    for (let i = 1; i < n; i++) {
      const t = a.a0 + (a.sweep * i) / n;
      pts.push([a.cx + a.r * Math.cos(t), a.cy + a.r * Math.sin(t)]);
    }
    pts.push([s.to[0], s.to[1]]);
  }
  return pts;
}

/** Exact length of a path (lines and true arcs). */
export function pathLength(p: Segs): number {
  let len = 0;
  let cur: Pt = p.start;
  for (const s of p.segments) {
    if (s.type === "line") len += Math.hypot(s.to[0] - cur[0], s.to[1] - cur[1]);
    else {
      const a = arc3(cur, s.through, s.to);
      len += a ? a.r * Math.abs(a.sweep) : Math.hypot(s.to[0] - cur[0], s.to[1] - cur[1]);
    }
    cur = s.to;
  }
  return len;
}

/** Closed outline as a polygon ring (no repeated last point). */
export function outlinePoints(o: FormOutline, tol = 0.002): Pt[] {
  if (o.shape === "circle") {
    const n = arcSteps(o.radius, 2 * Math.PI, tol);
    return Array.from({ length: n }, (_, i): Pt => [
      o.center[0] + o.radius * Math.cos((2 * Math.PI * i) / n),
      o.center[1] + o.radius * Math.sin((2 * Math.PI * i) / n),
    ]);
  }
  return flattenPath(o, tol).slice(0, -1);
}

export function polygonArea(ring: Pt[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x0, y0] = ring[i]!;
    const [x1, y1] = ring[(i + 1) % ring.length]!;
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/**
 * Exact area of a closed outline: πr² for a circle; for a path, the polygon through the
 * segment ends plus each arc's circular segment (r²/2)(θ − sin θ), signed with its sweep.
 */
export function outlineArea(o: FormOutline): number {
  if (o.shape === "circle") return Math.PI * o.radius * o.radius;
  const ends: Pt[] = [o.start, ...o.segments.map((s) => s.to)];
  let a = polygonArea(ends.slice(0, -1));
  let cur: Pt = o.start;
  for (const s of o.segments) {
    if (s.type === "arc") {
      const c = arc3(cur, s.through, s.to);
      if (c) a += ((c.r * c.r) / 2) * (c.sweep - Math.sin(c.sweep));
    }
    cur = s.to;
  }
  return Math.abs(a);
}

/** Unit tangent at the start (t = 0) or end (t = 1) of a segment starting at `from`. */
function segTangent(from: Pt, s: FormPath["segments"][number], end: boolean): Pt {
  if (s.type === "line") {
    const l = Math.hypot(s.to[0] - from[0], s.to[1] - from[1]) || 1;
    return [(s.to[0] - from[0]) / l, (s.to[1] - from[1]) / l];
  }
  const a = arc3(from, s.through, s.to);
  if (!a) return [1, 0];
  const ang = a.a0 + (end ? a.sweep : 0);
  const k = Math.sign(a.sweep) || 1;
  return [-Math.sin(ang) * k, Math.cos(ang) * k];
}

/**
 * Distances along a path where it changes direction (joints whose tangents differ by more
 * than 1°); smooth joints, such as the two arcs of a circle, are not corners. A closed path's
 * start counts as a corner unless it joins smoothly.
 */
export function wallCorners(p: FormPath): number[] {
  const out: number[] = [];
  let cur: Pt = p.start;
  let acc = 0;
  const segs = p.segments;
  const lens: number[] = [];
  for (const s of segs) {
    const a = s.type === "arc" ? arc3(cur, s.through, s.to) : null;
    lens.push(a ? a.r * Math.abs(a.sweep) : Math.hypot(s.to[0] - cur[0], s.to[1] - cur[1]));
    cur = s.to;
  }
  const starts: Pt[] = [p.start, ...segs.map((s) => s.to)];
  const bend = (i: number, j: number) => {
    const t1 = segTangent(starts[i]!, segs[i]!, true);
    const t2 = segTangent(starts[j]!, segs[j]!, false);
    return t1[0] * t2[0] + t1[1] * t2[1] < Math.cos(Math.PI / 180);
  };
  for (let i = 0; i + 1 < segs.length; i++) {
    acc += lens[i]!;
    if (bend(i, i + 1)) out.push(acc);
  }
  return out;
}

function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = o(c, d, a);
  const d2 = o(c, d, b);
  const d3 = o(a, b, c);
  const d4 = o(a, b, d);
  return (
    ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12)) &&
    ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12))
  );
}

/** True when a closed ring crosses itself (proper crossings of non-adjacent edges). */
export function ringSelfIntersects(ring: Pt[]): boolean {
  const n = ring.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      if (segmentsCross(ring[i]!, ring[(i + 1) % n]!, ring[j]!, ring[(j + 1) % n]!)) return true;
    }
  return false;
}

interface Box3 {
  min: [number, number, number];
  max: [number, number, number];
}
const bbox2 = (pts: Pt[]) => ({
  x0: Math.min(...pts.map((p) => p[0])),
  y0: Math.min(...pts.map((p) => p[1])),
  x1: Math.max(...pts.map((p) => p[0])),
  y1: Math.max(...pts.map((p) => p[1])),
});

/** Outer extent of one element as specified (cuts ignored: they only remove material). */
export function formGeometryBox(g: FormGeometry, z0: number): Box3 {
  switch (g.type) {
    case "wall": {
      const pts = flattenPath(g.path, 0.01);
      const b = bbox2(pts);
      // Mitred corners reach further than t/2 at sharp turns (the worker caps mitres at 10×).
      let reach = g.thickness / 2;
      for (let i = 1; i + 1 < pts.length; i++) {
        const [a, p, c] = [pts[i - 1]!, pts[i]!, pts[i + 1]!];
        const u = Math.atan2(p[1] - a[1], p[0] - a[0]);
        const v = Math.atan2(c[1] - p[1], c[0] - p[0]);
        let turn = Math.abs(v - u);
        if (turn > Math.PI) turn = 2 * Math.PI - turn;
        reach = Math.max(
          reach,
          Math.min(10, 1 / Math.max(Math.cos(turn / 2), 0.1)) * (g.thickness / 2),
        );
      }
      return {
        min: [b.x0 - reach, b.y0 - reach, z0 + g.base],
        max: [b.x1 + reach, b.y1 + reach, z0 + g.base + g.height],
      };
    }
    case "extrusion": {
      const b = bbox2(outlinePoints(g.outline, 0.001));
      return { min: [b.x0, b.y0, z0 + g.base], max: [b.x1, b.y1, z0 + g.base + g.height] };
    }
    case "box":
      return {
        min: [g.min[0], g.min[1], z0 + g.min[2]],
        max: [g.max[0], g.max[1], z0 + g.max[2]],
      };
    case "revolution": {
      const prof = outlinePoints(g.profile, 0.001);
      const r = Math.max(...prof.map((p) => p[0]));
      const zs = prof.map((p) => p[1]);
      return {
        min: [g.center[0] - r, g.center[1] - r, z0 + g.base + Math.min(...zs)],
        max: [g.center[0] + r, g.center[1] + r, z0 + g.base + Math.max(...zs)],
      };
    }
    case "dome":
      return {
        min: [g.center[0] - g.radius, g.center[1] - g.radius, z0 + g.base],
        max: [g.center[0] + g.radius, g.center[1] + g.radius, z0 + g.base + (g.rise ?? g.radius)],
      };
    case "loft": {
      const all = g.sections.flatMap((s) => outlinePoints(s.outline, 0.001));
      const b = bbox2(all);
      const zs = g.sections.map((s) => s.z);
      return { min: [b.x0, b.y0, z0 + Math.min(...zs)], max: [b.x1, b.y1, z0 + Math.max(...zs)] };
    }
  }
}

// --- validation ----------------------------------------------------------------------

type Issue = { path: (string | number)[]; message: string };

function checkOutline(o: FormOutline, where: (string | number)[], out: Issue[], halfPlane = false) {
  if (o.shape === "path") {
    let pts: Pt[];
    try {
      pts = flattenPath(o, 0.005);
    } catch (e) {
      out.push({ path: where, message: (e as Error).message });
      return;
    }
    const [f, l] = [pts[0]!, pts[pts.length - 1]!];
    if (Math.hypot(f[0] - l[0], f[1] - l[1]) > 1e-6) {
      out.push({ path: where, message: "an outline must end exactly where it starts" });
      return;
    }
    const ring = pts.slice(0, -1);
    if (ringSelfIntersects(ring)) out.push({ path: where, message: "the outline crosses itself" });
    else if (Math.abs(polygonArea(ring)) < 1e-6)
      out.push({ path: where, message: "the outline has no area" });
    if (halfPlane && ring.some((p) => p[0] < -1e-9))
      out.push({
        path: where,
        message: "a revolved profile must stay at radius ≥ 0 (x is the radius)",
      });
  } else if (halfPlane && o.center[0] - o.radius < -1e-9)
    out.push({
      path: where,
      message: "a revolved profile must stay at radius ≥ 0 (x is the radius)",
    });
}

function checkGeometry(g: FormGeometry, where: (string | number)[], out: Issue[]) {
  switch (g.type) {
    case "wall": {
      let pts: Pt[];
      try {
        pts = flattenPath(g.path, 0.005);
      } catch (e) {
        out.push({ path: [...where, "path"], message: (e as Error).message });
        return;
      }
      let cur: Pt = g.path.start;
      g.path.segments.forEach((s, i) => {
        if (Math.hypot(s.to[0] - cur[0], s.to[1] - cur[1]) < 1e-6)
          out.push({
            path: [...where, "path", "segments", i],
            message: "a segment has zero length",
          });
        if (s.type === "arc") {
          const a = arc3(cur, s.through, s.to);
          if (a && a.r <= g.thickness / 2)
            out.push({
              path: [...where, "path", "segments", i],
              message: `arc radius ${a.r.toFixed(3)} m is too tight for a ${g.thickness} m thick wall`,
            });
        }
        cur = s.to;
      });
      if (pts.length > 3) {
        const closed = Math.hypot(pts[0]![0] - pts.at(-1)![0], pts[0]![1] - pts.at(-1)![1]) < 1e-6;
        const ring = closed ? pts.slice(0, -1) : pts;
        if (closed ? ringSelfIntersects(ring) : openSelfIntersects(ring))
          out.push({ path: [...where, "path"], message: "the wall's centreline crosses itself" });
      }
      return;
    }
    case "extrusion":
      checkOutline(g.outline, [...where, "outline"], out);
      (g.holes ?? []).forEach((h, i) => checkOutline(h, [...where, "holes", i], out));
      return;
    case "box":
      if (!g.max.every((v, i) => v > g.min[i]!))
        out.push({ path: where, message: "a box needs max greater than min on every axis" });
      return;
    case "revolution":
      checkOutline(g.profile, [...where, "profile"], out, true);
      return;
    case "dome": {
      const rise = g.rise ?? g.radius;
      if (g.thickness >= rise)
        out.push({ path: where, message: "the dome's thickness must be less than its rise" });
      const rho = (g.radius ** 2 + rise ** 2) / (2 * rise);
      if (rho - g.thickness <= Math.abs(rise - rho))
        out.push({ path: where, message: "the dome is too thick for its rise" });
      return;
    }
    case "loft":
      g.sections.forEach((s, i) => {
        checkOutline(s.outline, [...where, "sections", i, "outline"], out);
        if (i > 0 && s.z <= g.sections[i - 1]!.z)
          out.push({
            path: [...where, "sections", i, "z"],
            message: "loft sections must rise strictly",
          });
      });
      return;
  }
}

function openSelfIntersects(pts: Pt[]): boolean {
  for (let i = 0; i + 1 < pts.length; i++)
    for (let j = i + 2; j + 1 < pts.length; j++)
      if (segmentsCross(pts[i]!, pts[i + 1]!, pts[j]!, pts[j + 1]!)) return true;
  return false;
}

export const formBuildingSpecificationSchema = baseFormBuildingSchema.superRefine((s, ctx) => {
  const issues: Issue[] = [];
  const seen = new Set<string>();
  const unique = (x: string, where: (string | number)[]) => {
    if (seen.has(x)) issues.push({ path: where, message: `id "${x}" is used twice` });
    seen.add(x);
  };
  const b = s.building;
  const levels = new Map(b.levels.map((l) => [l.id, l]));
  b.levels.forEach((l, i) => unique(l.id, ["building", "levels", i, "id"]));
  const walls = new Map<string, Extract<FormGeometry, { type: "wall" }>>();
  let segments = 0;
  b.elements.forEach((el, i) => {
    const where = ["building", "elements", i];
    unique(el.id, [...where, "id"]);
    if (!levels.has(el.level))
      issues.push({ path: [...where, "level"], message: `unknown level "${el.level}"` });
    checkGeometry(el.geometry, [...where, "geometry"], issues);
    (el.cuts ?? []).forEach((c, k) => checkGeometry(c, [...where, "cuts", k], issues));
    if (el.geometry.type === "wall") {
      walls.set(el.id, el.geometry);
      segments += el.geometry.path.segments.length;
    }
  });
  if (segments > 2000)
    issues.push({ path: ["building", "elements"], message: "more than 2000 wall segments" });
  b.spaces.forEach((sp, i) => {
    unique(sp.id, ["building", "spaces", i, "id"]);
    if (!levels.has(sp.level))
      issues.push({
        path: ["building", "spaces", i, "level"],
        message: `unknown level "${sp.level}"`,
      });
    checkOutline(sp.outline, ["building", "spaces", i, "outline"], issues);
    (sp.holes ?? []).forEach((h, k) =>
      checkOutline(h, ["building", "spaces", i, "holes", k], issues),
    );
  });
  b.openings.forEach((o, i) => {
    const where = ["building", "openings", i];
    unique(o.id, [...where, "id"]);
    const w = walls.get(o.host);
    if (!w) {
      issues.push({ path: [...where, "host"], message: `host "${o.host}" is not a wall element` });
      return;
    }
    const len = pathLength(w.path);
    if (o.distance - o.width / 2 < -1e-9 || o.distance + o.width / 2 > len + 1e-9)
      issues.push({
        path: [...where, "distance"],
        message: `a ${o.width} m opening centred ${o.distance} m along the wall does not fit its ${len.toFixed(3)} m length`,
      });
    // An opening is a straight cut: it must not span a corner where the wall changes direction.
    const corner = wallCorners(w.path).find(
      (c) => c > o.distance - o.width / 2 + 1e-9 && c < o.distance + o.width / 2 - 1e-9,
    );
    if (corner !== undefined)
      issues.push({
        path: [...where, "distance"],
        message: `the opening spans a corner of its wall (at ${corner.toFixed(3)} m along it): move it along the wall`,
      });
    const sill = o.sill ?? (o.kind === "window" ? 0.9 : 0);
    if (sill + o.height > w.height + 1e-9)
      issues.push({
        path: [...where, "height"],
        message: `sill ${sill} m + height ${o.height} m is taller than the ${w.height} m wall`,
      });
  });
  b.stairs.forEach((st, i) => {
    unique(st.id, ["building", "stairs", i, "id"]);
    const lo = levels.get(st.from);
    const hi = levels.get(st.to);
    if (!lo || !hi || hi.elevation <= lo.elevation)
      issues.push({
        path: ["building", "stairs", i],
        message: "a stair runs from a level up to a higher level",
      });
  });
  for (const x of issues) ctx.addIssue({ code: "custom", path: x.path, message: x.message });
});

export type FormBuildingSpecification = z.infer<typeof formBuildingSpecificationSchema>;

export function isFormBuilding(input: unknown): boolean {
  return (
    typeof input === "object" &&
    input !== null &&
    (input as { schemaVersion?: unknown }).schemaVersion === "2.0" &&
    (input as { projectType?: unknown }).projectType === "architectural"
  );
}

export function parseFormBuilding(
  input: unknown,
):
  | { ok: true; spec: FormBuildingSpecification }
  | { ok: false; issues: { path: string; message: string }[] } {
  const r = formBuildingSpecificationSchema.safeParse(input);
  if (r.success) return { ok: true, spec: r.data };
  return {
    ok: false,
    issues: r.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
  };
}

/** What a correct IFC build must measure (see geometry-validation `validateBuilding`). */
export function formBuildingExpectation(spec: FormBuildingSpecification) {
  const b = spec.building;
  const level = new Map(b.levels.map((l) => [l.id, l]));
  const z = (id: string) => level.get(id)?.elevation ?? 0;
  const boxes = b.elements.map((el) => formGeometryBox(el.geometry, z(el.level)));
  for (const st of b.stairs) {
    const along = st.direction === "north" || st.direction === "south";
    boxes.push({
      min: [st.x, st.y, z(st.from)],
      max: [st.x + (along ? st.width : st.length), st.y + (along ? st.length : st.width), z(st.to)],
    });
  }
  const min = [0, 1, 2].map((i) => Math.min(...boxes.map((x) => x.min[i]!))) as [
    number,
    number,
    number,
  ];
  const max = [0, 1, 2].map((i) => Math.max(...boxes.map((x) => x.max[i]!))) as [
    number,
    number,
    number,
  ];
  return {
    storeys: b.levels.map((l) => ({ name: l.name })),
    rooms: b.spaces.map((sp) => ({
      id: sp.id,
      name: sp.name,
      netM2: outlineArea(sp.outline) - (sp.holes ?? []).reduce((a, h) => a + outlineArea(h), 0),
    })),
    openings: b.openings.map((o) => ({
      id: o.id,
      kind: o.kind,
      widthM: o.width,
      heightM: o.height,
      sillM: o.sill ?? (o.kind === "window" ? 0.9 : 0),
    })),
    bbox: { min, max },
    stairs: b.stairs.map((st) => ({ id: st.id, zMinM: z(st.from), zMaxM: z(st.to) })),
    freeForm: { elements: b.elements.map((el) => ({ id: el.id, name: el.name ?? el.id })) },
  };
}

/** Either building specification version: 1.0 (rooms) or 2.0 (free-form). */
export type AnyBuildingSpecification =
  import("./building.js").BuildingSpecification | FormBuildingSpecification;

export function parseAnyBuilding(
  input: unknown,
):
  | { ok: true; spec: AnyBuildingSpecification }
  | { ok: false; issues: { path: string; message: string }[] } {
  return isFormBuilding(input) ? parseFormBuilding(input) : parseBuildingSpecificationV1(input);
}
