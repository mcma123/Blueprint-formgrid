/**
 * Train mode core (Phase 7): an "extracted plan" read from an existing drawing → a FORMGRID
 * building specification, plus the accuracy of a recreation against the drawing.
 *
 * Rules (§ Phase 7 ground rules): the drawing is untrusted; dimensions come from the drawing's
 * own units or dimension strings, never invented; a scale found from dimension strings must be
 * confirmed by the user; every value the drawing does not give (wall thickness when it cannot be
 * measured, opening heights, storey height) is an explicit, listed assumption; the result is a
 * draft until a person confirms it.
 */
import { z } from "zod";
import {
  expectedBuildingAreas,
  parseBuildingSpecification,
  parseDesignSpecification,
  ROOM_TYPES,
  type BuildingSpecification,
} from "@formgrid/design-schema";

const num = z.number().refine(Number.isFinite, "must be finite");
const conf = z.number().min(0).max(1);
const rect = z.tuple([num, num, num, num]);

export const extractedPlanSchema = z.object({
  sourceKind: z.enum(["dxf", "svg", "ifc", "raster", "pdf"]),
  drawingUnit: z.string().max(16),
  metresPerUnit: z.number().positive().nullable(),
  storeys: z
    .array(
      z.object({
        name: z.string().min(1).max(80),
        rooms: z
          .array(
            z.object({
              label: z.string().min(1).max(80),
              typeHint: z.string().max(40).nullable().optional(),
              rect,
              area: z.number().nonnegative().optional(),
              rectangularity: z.number().min(0).max(1.0001).optional(),
              confidence: conf,
            }),
          )
          .max(80),
        openings: z
          .array(
            z.object({
              kind: z.enum(["door", "window"]),
              x: num,
              y: num,
              width: z.number().positive(),
              confidence: conf,
            }),
          )
          .max(300),
        outline: rect.nullable().optional(),
      }),
    )
    .min(1)
    .max(4),
  dimensions: z
    .array(
      z.object({
        text: z.string().max(40),
        valueM: z.number().positive().nullable(),
        lengthUnits: z.number().positive().nullable(),
        confidence: conf,
      }),
    )
    .max(500),
  issues: z.array(z.string().max(500)).max(100),
  /** A scale note read from the drawing (title block "SCALE 1:100"), in metres per drawing unit. */
  scaleNote: z
    .object({ text: z.string().max(80), metresPerUnit: z.number().positive() })
    .optional(),
});
export type ExtractedPlan = z.infer<typeof extractedPlanSchema>;

export interface ScaleResult {
  metresPerUnit: number;
  method: "units" | "dimension" | "title_block";
  evidence: string;
  /** Units are authoritative; a scale from dimension strings must be confirmed by the user. */
  needsConfirmation: boolean;
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length
    ? s.length % 2
      ? s[(s.length - 1) / 2]!
      : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2
    : NaN;
};

/** Scale from the drawing's own units, else from dimension strings that agree within 2 %. */
export function detectScale(plan: ExtractedPlan): ScaleResult | { error: string } {
  if (plan.metresPerUnit)
    return {
      metresPerUnit: plan.metresPerUnit,
      method: "units",
      evidence: `drawing units: ${plan.drawingUnit}`,
      needsConfirmation: false,
    };
  const ratios = plan.dimensions
    .filter((d) => d.valueM && d.lengthUnits)
    .map((d) => d.valueM! / d.lengthUnits!);
  if (plan.scaleNote) {
    // A written scale is evidence, checked against the dimension strings when there are any.
    const n = plan.scaleNote.metresPerUnit;
    const agree = ratios.filter((r) => Math.abs(r / n - 1) <= 0.02).length;
    if (!ratios.length || agree >= Math.ceil(ratios.length / 2))
      return {
        metresPerUnit: n,
        method: "title_block",
        evidence: `"${plan.scaleNote.text}" on the drawing${ratios.length ? `; ${agree} of ${ratios.length} dimension strings agree` : ""}`,
        needsConfirmation: true,
      };
  }
  if (!ratios.length)
    return {
      error:
        "no drawing units and no dimension string next to a measured line: enter the scale by hand",
    };
  const m = median(ratios);
  const agree = ratios.filter((r) => Math.abs(r / m - 1) <= 0.02);
  if (agree.length < Math.max(1, Math.ceil(ratios.length / 2)))
    return {
      error: `the dimension strings disagree (${agree.length} of ${ratios.length} within 2 %): enter the scale by hand`,
    };
  const mpu = agree.reduce((a, b) => a + b, 0) / agree.length;
  return {
    metresPerUnit: mpu,
    method: "dimension",
    evidence: `${agree.length} of ${ratios.length} dimension strings agree (1 unit = ${(mpu * 1000).toFixed(3)} mm)`,
    needsConfirmation: true,
  };
}

const TYPE_WORDS: [RegExp, (typeof ROOM_TYPES)[number]][] = [
  [/living|lounge|family|sitting|tv/i, "living"],
  [/kitchen|kitch|scullery/i, "kitchen"],
  [/dining|dinning/i, "dining"],
  [/bath|shower|en-?suite/i, "bathroom"],
  [/bed|master/i, "bedroom"],
  [/\bwc\b|toilet|lav/i, "toilet"],
  [/garage|carport/i, "garage"],
  [/hall|passage|corridor|entrance|foyer|lobby/i, "hall"],
  [/study|library/i, "study"],
  [/laundry|utility|wash/i, "laundry"],
  [/store|storage|pantry|closet|cupboard/i, "storage"],
  [/office/i, "office"],
  [/stair/i, "stair"],
];
export function roomTypeOf(label: string, hint?: string | null): (typeof ROOM_TYPES)[number] {
  if (hint && (ROOM_TYPES as readonly string[]).includes(hint))
    return hint as (typeof ROOM_TYPES)[number];
  for (const [re, t] of TYPE_WORDS) if (re.test(label) || (hint && re.test(hint))) return t;
  return "other";
}

type R = { x0: number; y0: number; x1: number; y1: number };
const overlap = (a0: number, a1: number, b0: number, b1: number) =>
  Math.min(a1, b1) - Math.max(a0, b0);

export interface RecreationOptions {
  name: string;
  storeyHeightM?: number;
  /** Override the measured/assumed wall thicknesses (metres). */
  exteriorWallM?: number;
  interiorWallM?: number;
}

export interface RecreationResult {
  ok: boolean;
  spec?: BuildingSpecification;
  issues: string[];
  assumptions: string[];
  walls: {
    exteriorM: number;
    interiorM: number;
    exteriorMeasured: boolean;
    interiorMeasured: boolean;
  };
  /** Source room index → recreated room id, per storey. */
  roomIds: string[][];
  /** Recreated coordinates = source metres − shift. */
  shiftM: [number, number];
}

/** Extracted plan (drawing units) + confirmed scale → building specification (millimetres). */
export function planToBuildingSpec(
  plan: ExtractedPlan,
  metresPerUnit: number,
  opts: RecreationOptions,
): RecreationResult {
  const issues: string[] = [];
  const assumptions: string[] = [];
  const s = metresPerUnit;
  const storeys = plan.storeys.map((st) => ({
    name: st.name,
    rooms: st.rooms.map((r) => ({
      ...r,
      b: { x0: r.rect[0] * s, y0: r.rect[1] * s, x1: r.rect[2] * s, y1: r.rect[3] * s },
    })),
    openings: st.openings.map((o) => ({ ...o, x: o.x * s, y: o.y * s, width: o.width * s })),
    outline: st.outline
      ? {
          x0: st.outline[0] * s,
          y0: st.outline[1] * s,
          x1: st.outline[2] * s,
          y1: st.outline[3] * s,
        }
      : null,
  }));

  // Wall thicknesses from the drawing: gaps between facing rooms (interior), gaps between rooms
  // and the building outline (exterior).
  const gaps: number[] = [];
  const outer: number[] = [];
  for (const st of storeys) {
    for (const a of st.rooms)
      for (const b of st.rooms) {
        if (a === b) continue;
        const gx = b.b.x0 - a.b.x1;
        if (gx > 0.02 && gx < 0.5 && overlap(a.b.y0, a.b.y1, b.b.y0, b.b.y1) > 0.3) gaps.push(gx);
        const gy = b.b.y0 - a.b.y1;
        if (gy > 0.02 && gy < 0.5 && overlap(a.b.x0, a.b.x1, b.b.x0, b.b.x1) > 0.3) gaps.push(gy);
      }
    if (st.outline)
      for (const r of st.rooms)
        for (const d of [
          r.b.x0 - st.outline.x0,
          st.outline.x1 - r.b.x1,
          r.b.y0 - st.outline.y0,
          st.outline.y1 - r.b.y1,
        ])
          if (d > 0.02 && d < 0.8) outer.push(d);
  }
  const ti = opts.interiorWallM ?? (gaps.length ? median(gaps) : 0.1);
  const te = opts.exteriorWallM ?? (outer.length ? median(outer) : 0.2);
  const interiorMeasured = opts.interiorWallM === undefined && gaps.length > 0;
  const exteriorMeasured = opts.exteriorWallM === undefined && outer.length > 0;
  if (!interiorMeasured && opts.interiorWallM === undefined)
    assumptions.push("interior walls 100 mm thick (not measurable from the drawing)");
  if (!exteriorMeasured && opts.exteriorWallM === undefined)
    assumptions.push("exterior walls 200 mm thick (no building outline in the drawing)");

  const roundMm = (m: number) => Math.round(m * 1000);
  const roomIds: string[][] = [];
  let minX = Infinity;
  let minY = Infinity;
  const centre: {
    st: number;
    rooms: { id: string; name: string; type: string; c: R; src: R }[];
  }[] = [];
  const usedNames = new Set<string>();
  let n = 0;
  storeys.forEach((st, si) => {
    const ids: string[] = [];
    const rooms = st.rooms.map((r) => {
      const others = st.rooms.filter((o) => o !== r);
      const tol = Math.max(ti, te) * 1.5 + 0.05;
      // For each side: the gap to the facing room, if any; else exterior.
      const side = (
        gap: (o: (typeof st.rooms)[number]) => number,
        ov: (o: (typeof st.rooms)[number]) => number,
        run: number,
      ) => {
        const facing = others.filter((o) => gap(o) >= -0.01 && gap(o) <= tol && ov(o) > 0.05);
        if (!facing.length) return te / 2;
        const covered = facing.reduce((a, o) => a + ov(o), 0);
        if (covered < 0.7 * run && Math.abs(te - ti) > 0.01)
          issues.push(
            `a side of ${r.label} is partly exterior and partly interior; its wall line follows the interior wall`,
          );
        return median(facing.map(gap)) / 2;
      };
      const w = r.b.x1 - r.b.x0;
      const d = r.b.y1 - r.b.y0;
      const ex = side(
        (o) => o.b.x0 - r.b.x1,
        (o) => overlap(r.b.y0, r.b.y1, o.b.y0, o.b.y1),
        d,
      );
      const wx = side(
        (o) => r.b.x0 - o.b.x1,
        (o) => overlap(r.b.y0, r.b.y1, o.b.y0, o.b.y1),
        d,
      );
      const nn = side(
        (o) => o.b.y0 - r.b.y1,
        (o) => overlap(r.b.x0, r.b.x1, o.b.x0, o.b.x1),
        w,
      );
      const ss = side(
        (o) => r.b.y0 - o.b.y1,
        (o) => overlap(r.b.x0, r.b.x1, o.b.x0, o.b.x1),
        w,
      );
      const c = { x0: r.b.x0 - wx, y0: r.b.y0 - ss, x1: r.b.x1 + ex, y1: r.b.y1 + nn };
      minX = Math.min(minX, c.x0);
      minY = Math.min(minY, c.y0);
      let name = r.label.trim().slice(0, 80);
      for (let k = 2; usedNames.has(`${si}:${name}`); k++)
        name = `${r.label.trim().slice(0, 74)} ${k}`;
      usedNames.add(`${si}:${name}`);
      const id = `r${++n}`;
      ids.push(id);
      if (r.confidence < 0.6)
        issues.push(
          `room ${r.label} was read with low confidence (${Math.round(r.confidence * 100)} %)`,
        );
      return { id, name, type: roomTypeOf(r.label, r.typeHint), c, src: r.b };
    });
    roomIds.push(ids);
    centre.push({ st: si, rooms });
  });
  if (!Number.isFinite(minX))
    return {
      ok: false,
      issues: ["no rooms were found in the drawing"],
      assumptions,
      walls: { exteriorM: te, interiorM: ti, exteriorMeasured, interiorMeasured },
      roomIds,
      shiftM: [0, 0],
    };

  // Snap: shared wall lines must coincide exactly. Cluster every edge coordinate within 6 mm.
  const snap = (vals: number[]) => {
    const sorted = [...new Set(vals.map(roundMm))].sort((a, b) => a - b);
    const map = new Map<number, number>();
    let group: number[] = [];
    const flush = () => {
      const m = Math.round(group.reduce((a, b) => a + b, 0) / group.length);
      for (const g of group) map.set(g, m);
      group = [];
    };
    for (const v of sorted) {
      if (group.length && v - group[group.length - 1]! > 6) flush();
      group.push(v);
    }
    if (group.length) flush();
    return (m: number) => map.get(roundMm(m))!;
  };
  const all = centre.flatMap((s) => s.rooms);
  const sx = snap(all.flatMap((r) => [r.c.x0 - minX, r.c.x1 - minX]));
  const sy = snap(all.flatMap((r) => [r.c.y0 - minY, r.c.y1 - minY]));

  const heightM = opts.storeyHeightM ?? 2.7;
  if (opts.storeyHeightM === undefined)
    assumptions.push("storey height 2.7 m (plans do not show heights)");
  let elevation = 0;
  const specStoreys = storeys.map((st, si) => {
    const rooms = centre[si]!.rooms.map((r) => {
      const x0 = sx(r.c.x0 - minX);
      const y0 = sy(r.c.y0 - minY);
      return {
        id: r.id,
        name: r.name,
        type: r.type,
        x: x0,
        y: y0,
        width: sx(r.c.x1 - minX) - x0,
        depth: sy(r.c.y1 - minY) - y0,
      };
    });
    // Openings: onto the nearest room side (wall centre line) they sit on.
    const openings: {
      id: string;
      kind: "door" | "window";
      room: string;
      side: "south" | "north" | "west" | "east";
      offset: number;
      width: number;
      height: number;
      sill?: number;
    }[] = [];
    st.openings.forEach((o, i) => {
      const px = roundMm(o.x - minX);
      const py = roundMm(o.y - minY);
      const w = roundMm(o.width);
      let best: {
        room: string;
        side: "south" | "north" | "west" | "east";
        dist: number;
        offset: number;
        len: number;
      } | null = null;
      for (const r of rooms) {
        const sides = [
          ["south", r.y, r.x, r.x + r.width, true],
          ["north", r.y + r.depth, r.x, r.x + r.width, true],
          ["west", r.x, r.y, r.y + r.depth, false],
          ["east", r.x + r.width, r.y, r.y + r.depth, false],
        ] as const;
        for (const [sd, c, s0, s1, horiz] of sides) {
          const along = horiz ? px : py;
          const dist = Math.abs((horiz ? py : px) - c);
          if (dist > Math.max(te, ti) * 1000 || along < s0 - 50 || along > s1 + 50) continue;
          if (!best || dist < best.dist)
            best = { room: r.id, side: sd, dist, offset: along - w / 2 - s0, len: s1 - s0 };
        }
      }
      if (!best) {
        issues.push(`${o.kind} ${i + 1} is not on any wall and was left out`);
        return;
      }
      if (w > best.len) {
        issues.push(
          `${o.kind} ${i + 1} (${w} mm) is wider than the wall it sits on and was left out`,
        );
        return;
      }
      if (o.confidence < 0.6)
        issues.push(
          `${o.kind} ${i + 1} was read with low confidence (${Math.round(o.confidence * 100)} %)`,
        );
      const offset = Math.min(Math.max(0, Math.round(best.offset)), best.len - w);
      openings.push({
        id: `${o.kind === "door" ? "D" : "W"}${i + 1}`,
        kind: o.kind,
        room: best.room,
        side: best.side,
        offset,
        width: w,
        ...(o.kind === "door" ? { height: 2100 } : { height: 1200, sill: 900 }),
      });
    });
    const el = elevation;
    elevation += roundMm(heightM) + 200;
    return {
      id: `s${si + 1}`,
      name: st.name || `Storey ${si + 1}`,
      elevation: el,
      height: roundMm(heightM),
      rooms,
      openings,
    };
  });
  if (storeys.some((s) => s.openings.length))
    assumptions.push(
      "doors 2100 mm high; windows 1200 mm high with a 900 mm sill (plans do not show heights)",
    );
  assumptions.push("flat roof 250 mm, slab 200 mm (not shown on a plan)");
  if (storeys.length > 1)
    assumptions.push("storeys stacked at storey height + 200 mm slab; stairs are not recreated");

  const raw = {
    schemaVersion: "1.0",
    projectType: "architectural",
    name: opts.name.slice(0, 120) || "Recreated plan",
    units: "mm",
    building: {
      walls: { exteriorThickness: roundMm(te), interiorThickness: roundMm(ti) },
      slab: { thickness: 200 },
      roof: { kind: "flat", thickness: 250, overhang: 0 },
      storeys: specStoreys,
    },
    assumptions: assumptions.slice(0, 50),
  };
  const parsed = parseBuildingSpecification(raw);
  if (!parsed.ok)
    return {
      ok: false,
      issues: [
        ...issues,
        ...parsed.issues.map((x) => (typeof x === "string" ? x : `${x.path}: ${x.message}`)),
      ],
      assumptions,
      walls: { exteriorM: te, interiorM: ti, exteriorMeasured, interiorMeasured },
      roomIds,
      shiftM: [minX, minY],
    };
  return {
    ok: true,
    spec: parsed.spec,
    issues,
    assumptions,
    walls: { exteriorM: te, interiorM: ti, exteriorMeasured, interiorMeasured },
    roomIds,
    shiftM: [minX, minY],
  };
}

export interface RoomAccuracy {
  label: string;
  roomId: string;
  sourceM2: number;
  recreatedM2: number;
  errorPct: number;
}
export interface RecreationAccuracy {
  roomsSource: number;
  roomsRecreated: number;
  rooms: RoomAccuracy[];
  maxAreaErrorPct: number;
  meanAreaErrorPct: number;
  openingsSource: number;
  openingsRecreated: number;
  maxOpeningPositionErrorM: number | null;
  wallLengthSourceM: number;
  wallLengthRecreatedM: number;
  withinTolerance: boolean;
  tolerancePct: number;
}

/**
 * Recreation vs the drawing: each room's inside-wall area on the drawing against the net area
 * of the recreated room (from the specification, or the IFC-measured areas when given), opening
 * positions, and total room perimeter.
 */
export function recreationAccuracy(
  plan: ExtractedPlan,
  metresPerUnit: number,
  result: RecreationResult,
  measured?: { roomId?: string; name: string; netAreaM2: number }[],
  tolerancePct = 2,
): RecreationAccuracy {
  if (!result.spec) throw new Error("no specification to compare");
  const s = metresPerUnit;
  const expected = expectedBuildingAreas(result.spec).rooms;
  const rooms: RoomAccuracy[] = [];
  let srcPerim = 0;
  let recPerim = 0;
  plan.storeys.forEach((st, si) => {
    st.rooms.forEach((r, i) => {
      const id = result.roomIds[si]?.[i];
      const specRoom = result.spec!.building.storeys[si]?.rooms.find((x) => x.id === id);
      const w = (r.rect[2] - r.rect[0]) * s;
      const d = (r.rect[3] - r.rect[1]) * s;
      const sourceM2 =
        r.area !== undefined && r.rectangularity !== undefined && r.rectangularity >= 0.99
          ? r.area * s * s
          : w * d;
      srcPerim += 2 * (w + d);
      const m = specRoom
        ? measured?.find((x) => x.roomId === id || x.name === specRoom.name)
        : undefined;
      const recreatedM2 = m ? m.netAreaM2 : (expected.find((e) => e.id === id)?.netM2 ?? 0);
      if (specRoom) {
        const ex = expected.find((e) => e.id === id);
        void ex;
        // Inside-wall perimeter of the recreated room, from its net area's rectangle.
      }
      rooms.push({
        label: r.label,
        roomId: id ?? "",
        sourceM2,
        recreatedM2,
        errorPct: sourceM2 ? (Math.abs(recreatedM2 - sourceM2) / sourceM2) * 100 : 100,
      });
    });
  });
  for (const st of result.spec.building.storeys)
    for (const r of st.rooms) {
      // Inside perimeter: centre-line rectangle minus half the walls (exact for rectangles).
      const net = expected.find((e) => e.id === r.id)?.netM2 ?? 0;
      const ratio =
        (r.width * r.depth) / 1e6 > 0 ? Math.sqrt(net / ((r.width * r.depth) / 1e6)) : 0;
      recPerim += (2 * (r.width + r.depth) * ratio) / 1000;
    }
  // Openings: centre of each recreated opening back in the source frame vs the source centre.
  let maxPos: number | null = null;
  let openingsRecreated = 0;
  plan.storeys.forEach((st, si) => {
    const sst = result.spec!.building.storeys[si];
    if (!sst) return;
    for (const o of sst.openings) {
      openingsRecreated++;
      const r = sst.rooms.find((x) => x.id === o.room)!;
      const mid = o.offset + o.width / 2;
      const [x, y] =
        o.side === "south"
          ? [r.x + mid, r.y]
          : o.side === "north"
            ? [r.x + mid, r.y + r.depth]
            : o.side === "west"
              ? [r.x, r.y + mid]
              : [r.x + r.width, r.y + mid];
      const idx = Number(o.id.slice(1)) - 1;
      const src = st.openings[idx];
      if (!src) continue;
      const e = Math.hypot(
        x / 1000 + result.shiftM[0] - src.x * s,
        y / 1000 + result.shiftM[1] - src.y * s,
      );
      maxPos = Math.max(maxPos ?? 0, e);
    }
  });
  const errs = rooms.map((r) => r.errorPct);
  const maxAreaErrorPct = errs.length ? Math.max(...errs) : 0;
  return {
    roomsSource: rooms.length,
    roomsRecreated: result.spec.building.storeys.reduce((a, st) => a + st.rooms.length, 0),
    rooms,
    maxAreaErrorPct,
    meanAreaErrorPct: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 0,
    openingsSource: plan.storeys.reduce((a, st) => a + st.openings.length, 0),
    openingsRecreated,
    maxOpeningPositionErrorM: maxPos,
    wallLengthSourceM: srcPerim,
    wallLengthRecreatedM: recPerim,
    withinTolerance: rooms.length > 0 && maxAreaErrorPct <= tolerancePct,
    tolerancePct,
  };
}

export interface SpecComparison {
  roomsExpected: number;
  roomsMatched: number;
  maxAreaErrorPct: number;
  meanAreaErrorPct: number;
  openingsExpected: number;
  openingsMatched: number;
  meanOpeningOffsetErrorMm: number | null;
  /** Opening position tolerance used: 100 mm or 1 % of the building's extent, the larger. */
  openingToleranceMm: number;
  /** Share of expected rooms matched within 2 % area and openings within the position tolerance. */
  score: number;
}

/** Evaluation: a recreation against the user-confirmed specification of the same drawing. */
export function compareSpecs(
  recreated: BuildingSpecification,
  confirmed: BuildingSpecification,
): SpecComparison {
  const ea = expectedBuildingAreas(confirmed).rooms;
  const ra = expectedBuildingAreas(recreated).rooms;
  const origin = (s: BuildingSpecification) => {
    const rs = s.building.storeys.flatMap((st) => st.rooms);
    return [Math.min(...rs.map((r) => r.x)), Math.min(...rs.map((r) => r.y))] as const;
  };
  const [cx, cy] = origin(confirmed);
  const [rx, ry] = origin(recreated);
  let matched = 0;
  const errs: number[] = [];
  const extent = (() => {
    const rs = confirmed.building.storeys.flatMap((st) => st.rooms);
    return Math.max(
      Math.max(...rs.map((r) => r.x + r.width)) - cx,
      Math.max(...rs.map((r) => r.y + r.depth)) - cy,
    );
  })();
  const factor = confirmed.units === "mm" ? 1 : confirmed.units === "cm" ? 10 : 1000;
  const tolMm = Math.max(100, 0.01 * extent * factor);
  let oExpected = 0;
  let oMatched = 0;
  const oErr: number[] = [];
  confirmed.building.storeys.forEach((cst, si) => {
    const rst = recreated.building.storeys[si];
    for (const c of cst.rooms) {
      const best = rst?.rooms
        .map((r) => {
          const ix = overlap(c.x - cx, c.x - cx + c.width, r.x - rx, r.x - rx + r.width);
          const iy = overlap(c.y - cy, c.y - cy + c.depth, r.y - ry, r.y - ry + r.depth);
          const inter = ix > 0 && iy > 0 ? ix * iy : 0;
          return { r, iou: inter / (c.width * c.depth + r.width * r.depth - inter) };
        })
        .sort((a, b) => b.iou - a.iou)[0];
      if (!best || best.iou < 0.5) continue;
      const cArea = ea.find((e) => e.id === c.id)?.netM2 ?? 0;
      const rArea = ra.find((e) => e.id === best.r.id)?.netM2 ?? 0;
      const e = cArea ? (Math.abs(rArea - cArea) / cArea) * 100 : 100;
      errs.push(e);
      if (e <= 2) matched++;
      for (const o of cst.openings.filter((x) => x.room === c.id)) {
        oExpected++;
        const centre = (op: typeof o, r: typeof c, ox: number, oy: number) => {
          const mid = op.offset + op.width / 2;
          return op.side === "south"
            ? [r.x - ox + mid, r.y - oy]
            : op.side === "north"
              ? [r.x - ox + mid, r.y - oy + r.depth]
              : op.side === "west"
                ? [r.x - ox, r.y - oy + mid]
                : [r.x - ox + r.width, r.y - oy + mid];
        };
        const [ax, ay] = centre(o, c, cx, cy);
        const cands = rst!.openings
          .filter((x) => x.kind === o.kind)
          .map((x) => {
            const rr = rst!.rooms.find((q) => q.id === x.room)!;
            const [bx, by] = centre(x, rr, rx, ry);
            return Math.hypot(ax! - bx!, ay! - by!);
          });
        const d = cands.length ? Math.min(...cands) : Infinity;
        if (Number.isFinite(d)) oErr.push(d * factor);
        if (d * factor <= tolMm) oMatched++;
      }
    }
  });
  const roomsExpected = confirmed.building.storeys.reduce((a, s) => a + s.rooms.length, 0);
  const parts = roomsExpected + oExpected;
  return {
    roomsExpected,
    roomsMatched: matched,
    maxAreaErrorPct: errs.length ? Math.max(...errs) : 100,
    meanAreaErrorPct: errs.length ? errs.reduce((a, b) => a + b, 0) / errs.length : 100,
    openingsExpected: oExpected,
    openingsMatched: oMatched,
    meanOpeningOffsetErrorMm: oErr.length ? oErr.reduce((a, b) => a + b, 0) / oErr.length : null,
    openingToleranceMm: tolMm,
    score: parts ? (matched + oMatched) / parts : 0,
  };
}

// ------------------------------------------------------------------ mechanical drawings (7.2.5)
export const PART_SHAPES = ["box", "plate", "cylinder", "tube", "shaft"] as const;
export const extractedPartSchema = z.object({
  kind: z.literal("part"),
  sourceKind: z.enum(["dxf", "pdf"]),
  shape: z.enum(PART_SHAPES).nullable(),
  measured: z.record(z.string(), z.unknown()),
  views: z.unknown(),
  values: z.array(z.number()).max(200).default([]),
  scale: z
    .object({ paperPerMm: z.number().positive(), method: z.string(), evidence: z.string() })
    .nullable()
    .optional(),
  issues: z.array(z.string().max(500)).max(100),
});
export type ExtractedPart = z.infer<typeof extractedPartSchema>;

const num2 = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null);
const mm2 = (v: number) => Math.round(v * 100) / 100;

export interface PartRecreation {
  ok: boolean;
  spec?: DesignSpecificationLike;
  issues: string[];
  assumptions: string[];
  /** Real sizes read from the drawing (mm), and the bounding box they imply [x, y, z]. */
  dims: Record<string, number>;
  expectedBox: [number, number, number] | null;
}
export type DesignSpecificationLike = {
  components: { type: string; parameters: Record<string, unknown> }[];
} & Record<string, unknown>;

/** Extracted part (paper units) + confirmed scale → a FORMGRID part specification (mm). */
export function partToDesignSpec(
  part: ExtractedPart,
  paperPerMm: number,
  name: string,
): PartRecreation {
  const issues = [...part.issues];
  const assumptions = [
    "no material is given on the drawing: none assigned",
    "edges sharp unless drawn otherwise",
  ];
  const m = part.measured;
  const r = (k: string) => {
    const v = num2(m[k]);
    return v === null ? null : mm2(v / paperPerMm);
  };
  const fail = (why: string): PartRecreation => ({
    ok: false,
    issues: [...issues, why],
    assumptions,
    dims: {},
    expectedBox: null,
  });
  let type: string;
  let parameters: Record<string, number>;
  let box: [number, number, number];
  switch (part.shape) {
    case "box":
    case "plate": {
      const L = r("length");
      const W = r("width");
      const H = r("height");
      if (!L || !W || !H) return fail("the part's length, width and height were not all found");
      const holes = m.holes as Record<string, unknown> | undefined;
      if (part.shape === "plate") {
        type = "plate";
        parameters = { length: L, width: W, thickness: H };
        if (holes) {
          const d = num2(holes.diameter);
          const sx = num2(holes.spacingX);
          const sy = num2(holes.spacingY);
          if (d && sx && sy) {
            Object.assign(parameters, {
              holeDiameter: mm2(d / paperPerMm),
              holeSpacingX: mm2(sx / paperPerMm),
              holeSpacingY: mm2(sy / paperPerMm),
            });
            assumptions.push("holes go through the plate");
          }
        }
      } else {
        type = "box";
        parameters = { length: L, width: W, height: H };
      }
      box = [L, W, H];
      break;
    }
    case "cylinder": {
      const D = r("diameter");
      const H = r("height");
      if (!D || !H) return fail("the diameter and height were not both found");
      type = "cylinder";
      parameters = { diameter: D, height: H };
      box = [D, D, H];
      break;
    }
    case "tube": {
      const OD = r("outerDiameter");
      const ID = r("innerDiameter");
      const H = r("height");
      if (!OD || !ID || !H)
        return fail("the outside and inside diameters and the height were not all found");
      type = "tube";
      parameters = { outerDiameter: OD, innerDiameter: ID, height: H };
      assumptions.push("the bore goes through");
      box = [OD, OD, H];
      break;
    }
    case "shaft": {
      const steps = (Array.isArray(m.steps) ? m.steps : []) as {
        diameter?: unknown;
        length?: unknown;
      }[];
      if (steps.length < 2 || steps.length > 4)
        return fail(`a stepped shaft needs 2 to 4 steps (${steps.length} found)`);
      type = "shaft";
      parameters = {};
      let total = 0;
      let dmax = 0;
      for (const [i, st] of steps.entries()) {
        const d = num2(st.diameter);
        const l = num2(st.length);
        if (!d || !l) return fail(`step ${i + 1} of the shaft is incomplete`);
        parameters[`diameter${i + 1}`] = mm2(d / paperPerMm);
        parameters[`length${i + 1}`] = mm2(l / paperPerMm);
        total += l / paperPerMm;
        dmax = Math.max(dmax, d / paperPerMm);
      }
      box = [mm2(dmax), mm2(dmax), mm2(total)];
      break;
    }
    default:
      return fail(
        "the part's shape is not one FORMGRID can recreate yet (box, plate, cylinder, tube, stepped shaft)",
      );
  }
  const raw = {
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: name.slice(0, 120) || "Recreated part",
    units: "mm",
    components: [{ id: "part", type, name: name.slice(0, 80) || "Part", parameters }],
    assumptions: assumptions.map((text, i) => ({
      id: `a${i + 1}`,
      text,
      source: "system" as const,
    })),
  };
  const parsed = parseDesignSpecification(raw);
  if (!parsed.ok)
    return fail(
      parsed.issues.map((x) => (typeof x === "string" ? x : `${x.path}: ${x.message}`)).join("; "),
    );
  return {
    ok: true,
    spec: parsed.spec as unknown as DesignSpecificationLike,
    issues,
    assumptions,
    dims: parameters,
    expectedBox: box,
  };
}

export interface PartAccuracy {
  checks: { name: string; drawingMm: number; recreatedMm: number; errorPct: number }[];
  maxErrorPct: number;
  withinTolerance: boolean;
  tolerancePct: number;
}

/** Drawing sizes vs the engine-measured bounding box of the built part. */
export function partAccuracy(
  expectedBox: [number, number, number],
  measured: { bboxMin: number[]; bboxMax: number[] },
  tolerancePct = 0.5,
): PartAccuracy {
  const names = ["X (length / diameter)", "Y (width / diameter)", "Z (height)"];
  const checks = names.map((name, i) => {
    const rec = (measured.bboxMax[i] ?? 0) - (measured.bboxMin[i] ?? 0);
    const dr = expectedBox[i]!;
    return {
      name,
      drawingMm: dr,
      recreatedMm: rec,
      errorPct: dr ? (Math.abs(rec - dr) / dr) * 100 : 100,
    };
  });
  const maxErrorPct = Math.max(...checks.map((c) => c.errorPct));
  return { checks, maxErrorPct, withinTolerance: maxErrorPct <= tolerancePct, tolerancePct };
}

/** Recreated part vs the specification the drawing came from: every parameter within tolerance. */
export function comparePartSpecs(
  recreated: DesignSpecificationLike,
  truth: DesignSpecificationLike,
  tolerancePct = 0.5,
) {
  const a = recreated.components[0]!;
  const b = truth.components[0]!;
  const flat = (p: Record<string, unknown>) => {
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(p)) {
      if (typeof v === "number") out[k] = v;
      else if (v && typeof v === "object")
        for (const [k2, v2] of Object.entries(v as Record<string, unknown>))
          if (typeof v2 === "number") out[`${k}.${k2}`] = v2;
    }
    return out;
  };
  const pa = flat(a.parameters);
  const pb = flat(b.parameters);
  const keys = Object.keys(pb);
  const params = keys.map((k) => ({
    name: k,
    truth: pb[k]!,
    recreated: pa[k] ?? null,
    errorPct: pa[k] !== undefined ? (Math.abs(pa[k]! - pb[k]!) / pb[k]!) * 100 : 100,
  }));
  const matched = params.filter((p) => p.errorPct <= tolerancePct).length;
  return {
    sameType: a.type === b.type,
    params,
    matched,
    expected: keys.length,
    score: a.type === b.type ? matched / Math.max(1, keys.length) : 0,
  };
}
