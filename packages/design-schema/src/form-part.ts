import { z } from "zod";
import {
  arc3,
  flattenPath,
  outlinePoints,
  polygonArea,
  ringSelfIntersects,
  type FormOutline,
  type Pt,
} from "./building-form.js";

/**
 * Free-form parts (Phase 9, ADR-017): an ordered list of solid operations that build ONE body,
 * like constructive solid geometry. The first operation creates the body; every later solid
 * operation adds to it, cuts from it or intersects with it (`mode`), and finishing operations
 * (shell, fillet, chamfer) act on it. The CAD translator turns each operation into allowlisted
 * SolidCraft commands; the model never writes engine commands.
 *
 * Coordinates: millimetres after resolving (the spec may use cm or m: the resolver scales
 * every length; angles stay in degrees). +Z up. Profiles are 2D outlines (lines and three-point
 * arcs, or circles) drawn on a sketch plane {origin, xDir, yDir}; an extrusion runs along
 * xDir × yDir.
 */

const LIMIT = 100_000; // mm
const n = z
  .number()
  .refine(Number.isFinite, "must be finite")
  .refine((v) => Math.abs(v) <= LIMIT, `must be within ±${LIMIT} mm`);
const pos = n.refine((v) => v > 0, "must be greater than zero");
const p2 = z.tuple([n, n]);
const p3 = z.tuple([n, n, n]);
const seg = z.discriminatedUnion("type", [
  z.object({ type: z.literal("line"), to: p2 }),
  z.object({ type: z.literal("arc"), through: p2, to: p2 }),
]);
export const partOutlineSchema = z.discriminatedUnion("shape", [
  z.object({ shape: z.literal("circle"), center: p2, radius: pos }),
  z.object({ shape: z.literal("path"), start: p2, segments: z.array(seg).min(2).max(200) }),
]);
const pathSchema = z.object({ start: p2, segments: z.array(seg).min(1).max(100) });
const planeSchema = z.object({
  origin: p3.default([0, 0, 0]),
  xDir: p3.default([1, 0, 0]),
  yDir: p3.default([0, 1, 0]),
});
export type PartPlane = z.infer<typeof planeSchema>;
const mode = z.enum(["add", "cut", "intersect"]).default("add");
const axis = z.enum(["X", "Y", "Z"]).default("Z");

export const formOperationSchema = z.discriminatedUnion("op", [
  z.object({ op: z.literal("box"), corner: p3, size: z.tuple([pos, pos, pos]), mode }),
  z.object({ op: z.literal("cylinder"), base: p3, axis, diameter: pos, height: pos, mode }),
  z.object({ op: z.literal("sphere"), center: p3, diameter: pos, mode }),
  z.object({
    op: z.literal("cone"),
    base: p3,
    axis,
    diameter: pos,
    topDiameter: n.refine((v) => v >= 0, "must not be negative").default(0),
    height: pos,
    mode,
  }),
  z.object({ op: z.literal("torus"), center: p3, major: pos, minor: pos, mode }),
  z.object({
    op: z.literal("extrude"),
    plane: planeSchema.default({ origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0] }),
    profile: partOutlineSchema,
    holes: z.array(partOutlineSchema).max(50).optional(),
    distance: pos,
    /** Draft angle of the side walls, degrees (positive: the far end is larger). */
    taper: n.refine((v) => Math.abs(v) < 60, "within ±60°").optional(),
    mode,
  }),
  z.object({
    op: z.literal("revolve"),
    /** About the vertical axis through `center` (x, y). Profile x = radius ≥ 0, y = height. */
    center: p2.default([0, 0]),
    profile: partOutlineSchema,
    angle: pos.refine((v) => v <= 360, "at most 360°").default(360),
    mode,
  }),
  z.object({
    op: z.literal("loft"),
    sections: z
      .array(z.object({ z: n, profile: partOutlineSchema }))
      .min(2)
      .max(12),
    mode,
  }),
  z.object({
    op: z.literal("sweep"),
    /** A round bar of `diameter` along `path`, drawn on `plane` (its start is the bar's end). */
    plane: planeSchema.default({ origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1] }),
    path: pathSchema,
    diameter: pos,
    mode,
  }),
  z.object({ op: z.literal("shell"), openFaces: z.array(p3).min(1).max(12), thickness: pos }),
  z.object({ op: z.literal("fillet"), edges: z.array(p3).min(1).max(64), radius: pos }),
  z.object({ op: z.literal("chamfer"), edges: z.array(p3).min(1).max(64), distance: pos }),
]);
export type FormOperation = z.infer<typeof formOperationSchema>;

const SOLID_OPS = new Set([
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

function outlineIssues(
  o: FormOutline,
  where: string,
  out: { path: string; message: string }[],
  radial = false,
) {
  if (o.shape === "circle") {
    if (radial && o.center[0] - o.radius < -1e-9)
      out.push({ path: where, message: "a revolved profile must stay at x (radius) ≥ 0" });
    return;
  }
  let pts: Pt[];
  try {
    pts = flattenPath(o, 0.01);
  } catch (e) {
    out.push({ path: where, message: (e as Error).message });
    return;
  }
  const [f, l] = [pts[0]!, pts.at(-1)!];
  if (Math.hypot(f[0] - l[0], f[1] - l[1]) > 1e-6) {
    out.push({ path: where, message: "a profile must end exactly where it starts" });
    return;
  }
  const ring = pts.slice(0, -1);
  if (ringSelfIntersects(ring)) out.push({ path: where, message: "the profile crosses itself" });
  else if (Math.abs(polygonArea(ring)) < 1e-9)
    out.push({ path: where, message: "the profile has no area" });
  if (radial && ring.some((p) => p[0] < -1e-9))
    out.push({ path: where, message: "a revolved profile must stay at x (radius) ≥ 0" });
}

const sub = (a: number[], b: number[]) => a.map((v, i) => v - b[i]!);
const cross = (a: number[], b: number[]) => [
  a[1]! * b[2]! - a[2]! * b[1]!,
  a[2]! * b[0]! - a[0]! * b[2]!,
  a[0]! * b[1]! - a[1]! * b[0]!,
];
const dot = (a: number[], b: number[]) => a.reduce((s, v, i) => s + v * b[i]!, 0);
const norm = (a: number[]) => Math.hypot(...a);

export const formPartRecipeSchema = z
  .object({ type: z.literal("form"), operations: z.array(formOperationSchema).min(1).max(60) })
  .superRefine((r, ctx) => {
    const issues: { path: string; message: string }[] = [];
    r.operations.forEach((o, i) => {
      const at = `operations.${i}`;
      if (i === 0 && (!SOLID_OPS.has(o.op) || ("mode" in o && o.mode !== "add")))
        issues.push({
          path: at,
          message: "the first operation must create the body (a solid with mode add)",
        });
      if ("plane" in o && o.plane) {
        const { xDir, yDir } = o.plane;
        if (
          norm(xDir) < 1e-9 ||
          norm(yDir) < 1e-9 ||
          Math.abs(dot(xDir, yDir)) > 1e-6 * norm(xDir) * norm(yDir)
        )
          issues.push({
            path: `${at}.plane`,
            message: "xDir and yDir must be non-zero and perpendicular",
          });
      }
      switch (o.op) {
        case "cone":
          if (o.topDiameter === o.diameter)
            issues.push({
              path: at,
              message: "a cone with equal diameters is a cylinder: use cylinder",
            });
          break;
        case "torus":
          if (o.minor >= o.major)
            issues.push({ path: at, message: "minor must be less than major" });
          break;
        case "extrude":
          outlineIssues(o.profile, `${at}.profile`, issues);
          (o.holes ?? []).forEach((h, k) => outlineIssues(h, `${at}.holes.${k}`, issues));
          break;
        case "revolve":
          outlineIssues(o.profile, `${at}.profile`, issues, true);
          break;
        case "loft":
          o.sections.forEach((s, k) => {
            outlineIssues(s.profile, `${at}.sections.${k}.profile`, issues);
            if (k > 0 && s.z <= o.sections[k - 1]!.z)
              issues.push({
                path: `${at}.sections.${k}.z`,
                message: "loft sections must rise strictly",
              });
          });
          break;
        case "sweep": {
          let cur = o.path.start;
          for (const [k, s] of o.path.segments.entries()) {
            if (s.type === "arc") {
              const a = arc3(cur, s.through, s.to);
              if (!a)
                issues.push({
                  path: `${at}.path.segments.${k}`,
                  message: "arc points are collinear",
                });
              else if (a.r < o.diameter / 2)
                issues.push({
                  path: `${at}.path.segments.${k}`,
                  message: "the bend is tighter than the bar's radius",
                });
            }
            cur = s.to;
          }
          break;
        }
      }
    });
    for (const x of issues)
      ctx.addIssue({ code: "custom", path: x.path.split("."), message: x.message });
  });
export type FormPartRecipe = z.infer<typeof formPartRecipeSchema>;

/** Scale every length in a form part (spec units → mm); angles and modes are kept. */
export function scaleFormOperations(ops: unknown, factor: number): unknown {
  const ANGLES = new Set(["angle", "taper"]);
  const DIRS = new Set(["xDir", "yDir"]);
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === "number") return key && ANGLES.has(key) ? v : v * factor;
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object")
      return Object.fromEntries(
        Object.entries(v).map(([k, x]) => [k, DIRS.has(k) ? x : walk(x, k)]),
      );
    return v;
  };
  return factor === 1 ? ops : walk(ops);
}

/** Map a point of a sketch plane to world coordinates. */
export function planePoint(pl: PartPlane, p: Pt): [number, number, number] {
  const ux = pl.xDir.map((v) => v / norm(pl.xDir));
  const uy = pl.yDir.map((v) => v / norm(pl.yDir));
  return [0, 1, 2].map((i) => pl.origin[i]! + p[0] * ux[i]! + p[1] * uy[i]!) as [
    number,
    number,
    number,
  ];
}

export function planeNormal(pl: PartPlane): [number, number, number] {
  const c = cross(pl.xDir, pl.yDir);
  const l = norm(c);
  return c.map((v) => v / l) as [number, number, number];
}

/** Flattening tolerance for the envelope, mm. */
const FLAT = 0.01;

const axisVec = (a: "X" | "Y" | "Z") => (a === "X" ? [1, 0, 0] : a === "Y" ? [0, 1, 0] : [0, 0, 1]);

/** Outer envelope of everything the part ADDS (cuts and intersections only remove material). */
export function formPartEnvelope(r: FormPartRecipe): {
  min: [number, number, number];
  max: [number, number, number];
} {
  const pts: number[][] = [];
  const box = (c: number[], half: number[]) => {
    pts.push(
      sub(c, half),
      c.map((v, i) => v + half[i]!),
    );
  };
  const along = (base: number[], ax: "X" | "Y" | "Z", r1: number, h: number) => {
    const a = axisVec(ax);
    const half = a.map((v) => (v ? 0 : r1));
    box(base, half);
    box(
      base.map((v, i) => v + a[i]! * h),
      half,
    );
  };
  for (const o of r.operations) {
    if ("mode" in o && o.mode !== "add") continue;
    switch (o.op) {
      case "box":
        pts.push(
          o.corner,
          o.corner.map((v, i) => v + o.size[i]!),
        );
        break;
      case "cylinder":
        along(o.base, o.axis, o.diameter / 2, o.height);
        break;
      case "sphere":
        box(o.center, [o.diameter / 2, o.diameter / 2, o.diameter / 2]);
        break;
      case "cone":
        along(o.base, o.axis, Math.max(o.diameter, o.topDiameter) / 2, o.height);
        break;
      case "torus":
        box(o.center, [o.major + o.minor, o.major + o.minor, o.minor]);
        break;
      case "extrude": {
        const nrm = planeNormal(o.plane);
        const grow = o.taper && o.taper > 0 ? o.distance * Math.tan((o.taper * Math.PI) / 180) : 0;
        for (const p of outlinePoints(o.profile, 0.01)) {
          const w = planePoint(o.plane, p);
          pts.push(
            w,
            w.map((v, i) => v + nrm[i]! * o.distance),
          );
          if (grow)
            box(
              w.map((v, i) => v + nrm[i]! * o.distance),
              [grow, grow, grow],
            );
        }
        break;
      }
      case "revolve": {
        const prof = outlinePoints(o.profile, 0.01);
        const rmax = Math.max(...prof.map((p) => p[0]));
        for (const p of prof) box([o.center[0], o.center[1], p[1]], [rmax, rmax, 0]);
        break;
      }
      case "loft":
        for (const s of o.sections)
          for (const p of outlinePoints(s.profile, 0.01)) pts.push([p[0], p[1], s.z]);
        break;
      case "sweep": {
        const rr = o.diameter / 2;
        for (const p of flattenPath(o.path, 0.01)) box(planePoint(o.plane, p), [rr, rr, rr]);
        break;
      }
    }
  }
  // Curves are flattened within FLAT mm above, so pad by that much (an arc's true extreme can
  // lie up to FLAT outside its flattened points).
  const min = [0, 1, 2].map((i) => Math.min(...pts.map((p) => p[i]!)) - FLAT) as [
    number,
    number,
    number,
  ];
  const max = [0, 1, 2].map((i) => Math.max(...pts.map((p) => p[i]!)) + FLAT) as [
    number,
    number,
    number,
  ];
  return { min, max };
}
