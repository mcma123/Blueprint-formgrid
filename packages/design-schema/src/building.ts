import { z } from "zod";

/**
 * Building specification (§9, §10, Phase 3): the intermediate representation the architectural
 * agent and the building form produce, and the BIM worker turns into IFC with IfcOpenShell.
 * An internal FORMGRID schema, not an IFC format.
 *
 * Conventions (shared with apps/bim-worker/src/formgrid_bim/layout.py):
 * - Rooms are axis-aligned rectangles dimensioned to WALL CENTRELINES; x/y is the south-west
 *   corner; +x is east, +y is north. A room edge on the footprint boundary carries an exterior
 *   wall, any other edge an interior wall; walls are centred on the line.
 * - Openings sit on one side of one room: `offset` runs from the side's west/south end to the
 *   opening's near edge. Windows default to a 900 mm sill, doors to 0.
 * - Lengths are in the spec's `units` (mm, cm or m). IFC is written in metres; the only
 *   conversion is `toMetres` below (ADR-006).
 */

export const BUILDING_UNITS = ["mm", "cm", "m"] as const;
export type BuildingUnit = (typeof BUILDING_UNITS)[number];
const M_PER: Record<BuildingUnit, number> = { mm: 0.001, cm: 0.01, m: 1 };
export function toMetres(value: number, unit: BuildingUnit): number {
  if (!Number.isFinite(value)) throw new RangeError("length must be finite");
  return value * M_PER[unit];
}
export function fromMetres(valueM: number, unit: BuildingUnit): number {
  return valueM / M_PER[unit];
}

export const ROOM_TYPES = [
  "living",
  "kitchen",
  "dining",
  "bedroom",
  "bathroom",
  "toilet",
  "garage",
  "hall",
  "study",
  "laundry",
  "storage",
  "office",
  "other",
] as const;
export const SIDES = ["south", "north", "west", "east"] as const;
export type Side = (typeof SIDES)[number];

const id = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, "ids start with a letter and use letters, digits, _ or -");
const pos = z
  .number()
  .refine(Number.isFinite, "must be finite")
  .refine((n) => n > 0, "must be greater than zero");
const coord = z.number().refine(Number.isFinite, "must be finite");
const nonneg = coord.refine((n) => n >= 0, "must not be negative");

export const roomSchema = z.object({
  id,
  name: z.string().min(1).max(80),
  type: z.enum(ROOM_TYPES).default("other"),
  x: coord,
  y: coord,
  width: pos,
  depth: pos,
});
export type RoomSpec = z.infer<typeof roomSchema>;

export const openingSchema = z.object({
  id,
  kind: z.enum(["door", "window"]),
  room: id,
  side: z.enum(SIDES),
  offset: nonneg,
  width: pos,
  height: pos,
  sill: nonneg.optional(),
});
export type OpeningSpec = z.infer<typeof openingSchema>;

export const storeySchema = z.object({
  id,
  name: z.string().min(1).max(80),
  elevation: coord.default(0),
  height: pos,
  rooms: z.array(roomSchema).min(1).max(60),
  openings: z.array(openingSchema).max(200).default([]),
  structure: z
    .object({
      columns: z
        .array(z.object({ id, x: coord, y: coord, size: pos }))
        .max(100)
        .default([]),
      beams: z
        .array(
          z.object({
            id,
            from: z.tuple([coord, coord]),
            to: z.tuple([coord, coord]),
            width: pos,
            depth: pos,
          }),
        )
        .max(100)
        .default([]),
    })
    .optional(),
});
export type StoreySpec = z.infer<typeof storeySchema>;

const baseBuildingSchema = z.object({
  schemaVersion: z.literal("1.0"),
  projectType: z.literal("architectural"),
  name: z.string().min(1).max(120),
  units: z.enum(BUILDING_UNITS).default("mm"),
  site: z.object({ name: z.string().min(1).max(120) }).optional(),
  building: z.object({
    name: z.string().min(1).max(120).optional(),
    walls: z.object({ exteriorThickness: pos, interiorThickness: pos }),
    slab: z.object({ thickness: pos }).optional(),
    roof: z
      .object({
        kind: z.literal("flat").default("flat"),
        thickness: pos,
        overhang: nonneg.optional(),
      })
      .optional(),
    materials: z.record(z.string(), z.string().min(1).max(80)).optional(),
    storeys: z.array(storeySchema).min(1),
  }),
  /** The user's own words, kept apart from what the agent assumed (§10). */
  requirements: z.array(z.string().max(500)).max(50).default([]),
  assumptions: z.array(z.string().max(500)).max(50).default([]),
  unresolvedQuestions: z
    .array(z.object({ question: z.string().max(500), blocking: z.boolean().default(false) }))
    .max(20)
    .default([]),
});

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}
const EPS = 1e-9;
const rect = (r: { x: number; y: number; width: number; depth: number }): Rect => ({
  x0: r.x,
  y0: r.y,
  x1: r.x + r.width,
  y1: r.y + r.depth,
});
const overlapArea = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
/** Length of edge contact between two rectangles (0 if they only touch at a corner). */
function contact(a: Rect, b: Rect): number {
  const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
  const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
  if ((Math.abs(a.x1 - b.x0) < EPS || Math.abs(b.x1 - a.x0) < EPS) && oy > EPS) return oy;
  if ((Math.abs(a.y1 - b.y0) < EPS || Math.abs(b.y1 - a.y0) < EPS) && ox > EPS) return ox;
  return 0;
}

export function sideSegment(r: RoomSpec, side: Side): [[number, number], [number, number]] {
  const { x0, y0, x1, y1 } = rect(r);
  if (side === "south")
    return [
      [x0, y0],
      [x1, y0],
    ];
  if (side === "north")
    return [
      [x0, y1],
      [x1, y1],
    ];
  if (side === "west")
    return [
      [x0, y0],
      [x0, y1],
    ];
  return [
    [x1, y0],
    [x1, y1],
  ];
}

export const buildingSpecificationSchema = baseBuildingSchema.superRefine((s, ctx) => {
  const { exteriorThickness: te, interiorThickness: ti } = s.building.walls;
  if (ti > te)
    ctx.addIssue({
      code: "custom",
      path: ["building", "walls", "interiorThickness"],
      message: "interior walls must not be thicker than exterior walls",
    });
  if (s.building.storeys.length > 1)
    ctx.addIssue({
      code: "custom",
      path: ["building", "storeys"],
      message: "one storey for now: multi-storey buildings are Phase 4",
    });
  s.building.storeys.forEach((st, si) => {
    const at = (...p: (string | number)[]) => ["building", "storeys", si, ...p];
    const ids = new Set<string>();
    st.rooms.forEach((r, ri) => {
      if (ids.has(r.id))
        ctx.addIssue({
          code: "custom",
          path: at("rooms", ri, "id"),
          message: `duplicate room id ${r.id}`,
        });
      ids.add(r.id);
      if (Math.min(r.width, r.depth) <= te)
        ctx.addIssue({
          code: "custom",
          path: at("rooms", ri),
          message: `room ${r.id} is not larger than its walls are thick`,
        });
    });
    const rects = st.rooms.map(rect);
    for (let i = 0; i < rects.length; i++)
      for (let j = i + 1; j < rects.length; j++)
        if (overlapArea(rects[i]!, rects[j]!) > EPS)
          ctx.addIssue({
            code: "custom",
            path: at("rooms", j),
            message: `rooms ${st.rooms[i]!.id} and ${st.rooms[j]!.id} overlap`,
          });
    // Connected footprint: every room reachable through shared edges.
    const seen = new Set([0]);
    const queue = [0];
    while (queue.length) {
      const i = queue.pop()!;
      rects.forEach((r, j) => {
        if (!seen.has(j) && contact(rects[i]!, r) > EPS) {
          seen.add(j);
          queue.push(j);
        }
      });
    }
    if (seen.size !== rects.length)
      ctx.addIssue({
        code: "custom",
        path: at("rooms"),
        message: "the rooms must form one connected footprint (rooms share walls)",
      });
    const byId = new Map(st.rooms.map((r) => [r.id, r]));
    const oIds = new Set<string>();
    const spans: { id: string; a: [number, number]; b: [number, number] }[] = [];
    st.openings.forEach((o, oi) => {
      if (oIds.has(o.id))
        ctx.addIssue({
          code: "custom",
          path: at("openings", oi, "id"),
          message: `duplicate opening id ${o.id}`,
        });
      oIds.add(o.id);
      const r = byId.get(o.room);
      if (!r) {
        ctx.addIssue({
          code: "custom",
          path: at("openings", oi, "room"),
          message: `unknown room ${o.room}`,
        });
        return;
      }
      const [[ax, ay], [bx, by]] = sideSegment(r, o.side);
      const len = Math.hypot(bx - ax, by - ay);
      if (o.offset + o.width > len + EPS)
        ctx.addIssue({
          code: "custom",
          path: at("openings", oi, "width"),
          message: `opening ${o.id} runs past the end of the ${o.side} side of ${o.room} (${len})`,
        });
      const sill = o.sill ?? (o.kind === "door" ? 0 : 0.9 / M_PER[s.units]);
      if (sill + o.height > st.height + EPS)
        ctx.addIssue({
          code: "custom",
          path: at("openings", oi, "height"),
          message: `opening ${o.id} is taller than the storey`,
        });
      const ux = (bx - ax) / len;
      const uy = (by - ay) / len;
      spans.push({
        id: o.id,
        a: [ax + ux * o.offset, ay + uy * o.offset],
        b: [ax + ux * (o.offset + o.width), ay + uy * (o.offset + o.width)],
      });
    });
    for (let i = 0; i < spans.length; i++)
      for (let j = i + 1; j < spans.length; j++) {
        const p = spans[i]!;
        const q = spans[j]!;
        const horizontal = Math.abs(p.a[1] - p.b[1]) < EPS && Math.abs(q.a[1] - q.b[1]) < EPS;
        const vertical = Math.abs(p.a[0] - p.b[0]) < EPS && Math.abs(q.a[0] - q.b[0]) < EPS;
        const k = horizontal ? 0 : 1;
        const sameLine = horizontal
          ? Math.abs(p.a[1] - q.a[1]) < EPS
          : vertical && Math.abs(p.a[0] - q.a[0]) < EPS;
        if (!sameLine) continue;
        const lo = Math.max(Math.min(p.a[k], p.b[k]), Math.min(q.a[k], q.b[k]));
        const hi = Math.min(Math.max(p.a[k], p.b[k]), Math.max(q.a[k], q.b[k]));
        if (hi - lo > EPS)
          ctx.addIssue({
            code: "custom",
            path: at("openings"),
            message: `openings ${p.id} and ${q.id} overlap on the same wall`,
          });
      }
  });
});
export type BuildingSpecification = z.infer<typeof buildingSpecificationSchema>;

export type BuildingParseResult =
  | { ok: true; spec: BuildingSpecification }
  | { ok: false; issues: { path: string; message: string }[] };

export function parseBuildingSpecification(input: unknown): BuildingParseResult {
  const r = buildingSpecificationSchema.safeParse(input);
  if (r.success) return { ok: true, spec: r.data };
  return {
    ok: false,
    issues: r.error.issues.map((i) => ({ path: i.path.map(String).join("."), message: i.message })),
  };
}

export function isBuildingSpecification(input: unknown): boolean {
  return (
    typeof input === "object" &&
    input !== null &&
    (input as { projectType?: unknown }).projectType === "architectural"
  );
}

/** JSON Schema for LLM structured output (shape only; cross-field checks run in parse). */
export function buildingSpecificationJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(baseBuildingSchema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
}

/** Union area of axis-aligned rectangles clipped to `clip` (coordinate compression). */
function unionArea(rects: Rect[], clip: Rect): number {
  const rs = rects
    .map((r) => ({
      x0: Math.max(r.x0, clip.x0),
      y0: Math.max(r.y0, clip.y0),
      x1: Math.min(r.x1, clip.x1),
      y1: Math.min(r.y1, clip.y1),
    }))
    .filter((r) => r.x1 - r.x0 > EPS && r.y1 - r.y0 > EPS);
  const xs = [...new Set(rs.flatMap((r) => [r.x0, r.x1]))].sort((a, b) => a - b);
  const ys = [...new Set(rs.flatMap((r) => [r.y0, r.y1]))].sort((a, b) => a - b);
  let area = 0;
  for (let i = 0; i + 1 < xs.length; i++)
    for (let j = 0; j + 1 < ys.length; j++) {
      const cx = (xs[i]! + xs[i + 1]!) / 2;
      const cy = (ys[j]! + ys[j + 1]!) / 2;
      if (rs.some((r) => cx > r.x0 && cx < r.x1 && cy > r.y0 && cy < r.y1))
        area += (xs[i + 1]! - xs[i]!) * (ys[j + 1]! - ys[j]!);
    }
  return area;
}

export interface ExpectedRoomArea {
  id: string;
  name: string;
  type: string;
  storey: string;
  /** Rectangle to wall centrelines. */
  grossM2: number;
  /** Inside the walls: what the IfcSpace geometry must measure. */
  netM2: number;
}

/**
 * Expected areas from the spec alone, by rectangle arithmetic: each room edge is split where
 * it touches neighbouring rooms (interior wall, half interior thickness) and elsewhere is on
 * the footprint boundary (exterior wall, half exterior thickness). Independent of the worker's
 * shapely implementation, so the two check each other.
 */
export function expectedBuildingAreas(spec: BuildingSpecification): {
  rooms: ExpectedRoomArea[];
  totalNetM2: number;
  totalGrossM2: number;
  /** Outer faces of the exterior walls, metres. */
  envelope: { minX: number; minY: number; maxX: number; maxY: number };
} {
  const u = spec.units;
  const m = (v: number) => toMetres(v, u);
  const te = m(spec.building.walls.exteriorThickness);
  const ti = m(spec.building.walls.interiorThickness);
  const rooms: ExpectedRoomArea[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const st of spec.building.storeys) {
    const rects = st.rooms.map((r) => ({
      r,
      b: { x0: m(r.x), y0: m(r.y), x1: m(r.x + r.width), y1: m(r.y + r.depth) },
    }));
    for (const { r, b } of rects) {
      minX = Math.min(minX, b.x0);
      minY = Math.min(minY, b.y0);
      maxX = Math.max(maxX, b.x1);
      maxY = Math.max(maxY, b.y1);
      const strips: Rect[] = [];
      const others = rects.filter((o) => o.r !== r).map((o) => o.b);
      // [fixed coordinate, run start, run end, horizontal?, inward sign]
      const sides: [number, number, number, boolean, number][] = [
        [b.y0, b.x0, b.x1, true, 1],
        [b.y1, b.x0, b.x1, true, -1],
        [b.x0, b.y0, b.y1, false, 1],
        [b.x1, b.y0, b.y1, false, -1],
      ];
      for (const [c, s0, s1, horizontal, inward] of sides) {
        const touching = others
          .filter((o) =>
            horizontal
              ? Math.abs((inward > 0 ? o.y1 : o.y0) - c) < EPS
              : Math.abs((inward > 0 ? o.x1 : o.x0) - c) < EPS,
          )
          .map((o) => (horizontal ? [o.x0, o.x1] : [o.y0, o.y1]) as [number, number])
          .map(([a, z]) => [Math.max(a, s0), Math.min(z, s1)] as [number, number])
          .filter(([a, z]) => z - a > EPS)
          .sort((p, q) => p[0] - q[0]);
        const pieces: [number, number, number][] = [];
        let cur = s0;
        for (const [a, z] of touching) {
          if (a > cur + EPS) pieces.push([cur, a, te]);
          pieces.push([Math.max(a, cur), z, ti]);
          cur = Math.max(cur, z);
        }
        if (s1 > cur + EPS) pieces.push([cur, s1, te]);
        for (const [a, z, t] of pieces) {
          const d = (t / 2) * inward;
          strips.push(
            horizontal
              ? { x0: a, x1: z, y0: Math.min(c, c + d), y1: Math.max(c, c + d) }
              : { y0: a, y1: z, x0: Math.min(c, c + d), x1: Math.max(c, c + d) },
          );
        }
      }
      const gross = (b.x1 - b.x0) * (b.y1 - b.y0);
      rooms.push({
        id: r.id,
        name: r.name,
        type: r.type,
        storey: st.name,
        grossM2: gross,
        netM2: gross - unionArea(strips, b),
      });
    }
  }
  return {
    rooms,
    totalNetM2: rooms.reduce((a, r) => a + r.netM2, 0),
    totalGrossM2: rooms.reduce((a, r) => a + r.grossM2, 0),
    envelope: {
      minX: minX - te / 2,
      minY: minY - te / 2,
      maxX: maxX + te / 2,
      maxY: maxY + te / 2,
    },
  };
}

/**
 * What a correct IFC build of this spec must measure: rooms (net areas), openings (sizes), and
 * the outer extent of everything built (walls, slab below storey level, roof and overhang).
 */
export function buildingExpectation(spec: BuildingSpecification): {
  storeys: { name: string }[];
  rooms: { id: string; name: string; netM2: number }[];
  openings: {
    id: string;
    kind: "door" | "window";
    widthM: number;
    heightM: number;
    sillM: number;
  }[];
  bbox: { min: [number, number, number]; max: [number, number, number] };
} {
  const u = spec.units;
  const m = (v: number) => toMetres(v, u);
  const areas = expectedBuildingAreas(spec);
  const b = spec.building;
  const slab = b.slab ? m(b.slab.thickness) : 0.2;
  const roof = b.roof ? m(b.roof.thickness) : 0.25;
  const overhang = b.roof?.overhang !== undefined ? m(b.roof.overhang) : 0;
  const lowest = Math.min(...b.storeys.map((s) => m(s.elevation)));
  const top = Math.max(...b.storeys.map((s) => m(s.elevation) + m(s.height)));
  const env = areas.envelope;
  return {
    storeys: b.storeys.map((s) => ({ name: s.name })),
    rooms: areas.rooms.map((r) => ({ id: r.id, name: r.name, netM2: r.netM2 })),
    openings: b.storeys.flatMap((s) =>
      s.openings.map((o) => ({
        id: o.id,
        kind: o.kind,
        widthM: m(o.width),
        heightM: m(o.height),
        sillM: o.sill !== undefined ? m(o.sill) : o.kind === "door" ? 0 : 0.9,
      })),
    ),
    bbox: {
      min: [env.minX - overhang, env.minY - overhang, lowest - slab],
      max: [env.maxX + overhang, env.maxY + overhang, top + roof],
    },
  };
}
