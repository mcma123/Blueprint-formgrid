import { z } from "zod";
import { ROOM_TYPES, stairRisers, STAIR_RULES, type BuildingSpecification } from "./building.js";

/**
 * Room programme → single-storey floor-plan specification (Phase 3, §11.4).
 *
 * The architectural agent (an LLM) only extracts a ROOM PROGRAMME from the user's words: which
 * rooms, roughly how big. Turning that into a plan is deterministic code, so the same programme
 * always gives the same plan and every rule is visible here:
 * - Two bands across a rectangular footprint: a PUBLIC band (living, kitchen, dining, garage,
 *   laundry, storage) and a PRIVATE band (bedrooms, bathrooms, study), joined by a hall that
 *   runs the full width. Rooms are dimensioned to wall centrelines (building.ts conventions).
 * - Band depths follow the deepest requirement (a garage needs ≥ 6 m); room widths follow their
 *   target areas, then the shorter band is stretched so the footprint has no gaps.
 * - Every room gets a door to the hall; habitable rooms get a window on an outside wall;
 *   bathrooms a small high window; the garage a vehicle door; the hall the front door.
 * Alternatives mirror the bands (public band south or north) and swap the order of rooms.
 */

export const programmeRoomSchema = z.object({
  name: z.string().min(1).max(80),
  type: z.enum(ROOM_TYPES),
  /** Target net-ish area in m²; null → the default for the type. */
  areaM2: z.number().positive().max(400).nullable(),
  /** 0 ground, 1 upper; null → bedrooms and bathrooms go upstairs in a two-storey house. */
  storey: z.number().int().min(0).max(1).nullable().default(null),
});
export const roomProgrammeSchema = z.object({
  name: z.string().min(1).max(120),
  rooms: z.array(programmeRoomSchema).min(1).max(30),
  storeyHeightMm: z.number().min(2200).max(6000).nullable(),
  exteriorWallMm: z.number().min(100).max(600).nullable(),
  interiorWallMm: z.number().min(50).max(300).nullable(),
  garageCars: z.number().int().min(0).max(3).nullable(),
  /** 1 or 2 storeys (Phase 4); null → 1. */
  storeys: z.number().int().min(1).max(2).nullable().default(null),
});
/** Input type: `storey` and `storeys` may be omitted (both default to null). */
export type RoomProgramme = z.input<typeof roomProgrammeSchema>;

const PRIVATE = new Set(["bedroom", "bathroom", "toilet", "study", "office"]);
/** Default target areas (m²), used only when the user gave none; reported as assumptions. */
export const DEFAULT_AREA_M2: Record<string, number> = {
  living: 24,
  kitchen: 14,
  dining: 12,
  bedroom: 12,
  bathroom: 6,
  toilet: 2.5,
  garage: 18,
  hall: 8,
  study: 9,
  laundry: 5,
  storage: 4,
  office: 10,
  other: 10,
};
const MIN_WIDTH_MM: Record<string, number> = {
  garage: 3200,
  bathroom: 1800,
  toilet: 1000,
  bedroom: 2700,
};
const HALL_DEPTH_MM = 1500;
const r100 = (mm: number) => Math.round(mm / 100) * 100;

export interface ProgrammeLayout {
  spec: BuildingSpecification;
  /** What the generator decided that the user did not say. */
  assumptions: string[];
  label: string;
}

interface Placed {
  id: string;
  name: string;
  type: (typeof ROOM_TYPES)[number];
  width: number;
}

function band(
  rooms: RoomProgramme["rooms"],
  depthMm: number,
  ids: Map<string, number>,
  assumptions: string[],
): Placed[] {
  return rooms.map((r) => {
    const area = r.areaM2 ?? DEFAULT_AREA_M2[r.type] ?? 10;
    if (r.areaM2 === null) assumptions.push(`${r.name}: ${area} m² (default for a ${r.type})`);
    const base = r.type.replace(/[^a-z]/g, "");
    const n = (ids.get(base) ?? 0) + 1;
    ids.set(base, n);
    return {
      id: `${base}${n}`,
      name: r.name,
      type: r.type,
      width: Math.max(MIN_WIDTH_MM[r.type] ?? 2000, r100((area * 1e6) / depthMm)),
    };
  });
}

function stretch(rooms: Placed[], total: number): void {
  const sum = rooms.reduce((a, r) => a + r.width, 0);
  let extra = total - sum;
  if (extra <= 0 || !rooms.length) return;
  const each = Math.floor(extra / rooms.length / 100) * 100;
  for (const r of rooms) {
    r.width += each;
    extra -= each;
  }
  rooms[rooms.length - 1]!.width += extra; // remainder (multiple of 100) to the last room
}

/** Deterministic layouts for a programme: index 0 is the default, the rest are alternatives. */
export function programmeLayouts(p: RoomProgramme): ProgrammeLayout[] {
  const variants: { mirrored: boolean; reversed: boolean; label: string }[] = [
    { mirrored: false, reversed: false, label: "public rooms to the south, bedrooms to the north" },
    { mirrored: true, reversed: false, label: "bedrooms to the south, public rooms to the north" },
    { mirrored: false, reversed: true, label: "public rooms to the south, room order reversed" },
  ];
  return variants.map((v) => layout(p, v.mirrored, v.reversed, v.label));
}

function layout(
  p: RoomProgramme,
  mirrored: boolean,
  reversed: boolean,
  label: string,
): ProgrammeLayout {
  const assumptions: string[] = ["Rooms dimensioned to wall centrelines; flat roof"];
  const te = p.exteriorWallMm ?? 230;
  const ti = p.interiorWallMm ?? 110;
  const height = p.storeyHeightMm ?? 2700;
  const slab = 200;
  const storeys = p.storeys ?? 1;
  if (p.exteriorWallMm === null) assumptions.push(`Exterior walls ${te} mm`);
  if (p.interiorWallMm === null) assumptions.push(`Interior walls ${ti} mm`);
  if (p.storeyHeightMm === null) assumptions.push(`Storey height ${height} mm`);
  assumptions.push(storeys === 2 ? "Two storeys" : "Single storey");

  const cars = p.garageCars ?? (p.rooms.some((r) => r.type === "garage") ? 1 : 0);
  const rooms = p.rooms
    .filter((r) => r.type !== "hall" && r.type !== "stair")
    .map((r) =>
      r.type === "garage" && r.areaM2 === null ? { ...r, areaM2: cars >= 2 ? 36 : 18 } : r,
    );
  const upstairs = (r: (typeof rooms)[number]) =>
    storeys === 2 && r.type !== "garage" && (r.storey ?? (PRIVATE.has(r.type) ? 1 : 0)) === 1;
  if (storeys === 2) assumptions.push("Bedrooms and bathrooms upstairs unless stated otherwise");
  const ground = rooms.filter((r) => !upstairs(r));
  const upper = rooms.filter(upstairs);
  const pub = ground.filter((r) => !PRIVATE.has(r.type));
  const priv = ground.filter((r) => PRIVATE.has(r.type));
  if (reversed) {
    pub.reverse();
    priv.reverse();
    upper.reverse();
  }

  // A two-storey house gets a stair room at the west end of the public band.
  const rise = (height + slab) / 1000;
  const risers = stairRisers(rise);
  const going = 250;
  const stairLen = risers * going;
  const STAIR_W = 1000;
  const STAIR_ROOM_W = 2400;
  const DOOR_LANDING = 700;
  let pubDepth = pub.some((r) => r.type === "garage") ? 6000 : 5000;
  if (storeys === 2) {
    const need = Math.ceil((stairLen + te / 2 + ti / 2 + 100 + DOOR_LANDING) / 100) * 100;
    if (need > pubDepth) {
      pubDepth = need;
      assumptions.push(`Ground rooms ${pubDepth} mm deep to fit the stair`);
    }
    assumptions.push(
      `Straight stair, ${risers} risers of ${Math.round((rise * 1000) / risers)} mm, ${going} mm goings, 1000 mm wide`,
    );
  }
  const privDepth = 4000;
  const ids = new Map<string, number>();
  const pubRooms = band(pub, pubDepth, ids, assumptions);
  const privRooms = band(priv, privDepth, ids, assumptions);
  const upRooms = band(upper, pubDepth, ids, assumptions);
  const garage = pubRooms.find((r) => r.type === "garage");
  if (garage && cars >= 2) garage.width = Math.max(garage.width, 6000);
  const stairRoom: Placed | null =
    storeys === 2 ? { id: "stair", name: "Stair", type: "stair", width: STAIR_ROOM_W } : null;
  const sum = (rs: Placed[]) => rs.reduce((a, r) => a + r.width, 0);
  const extra = stairRoom ? STAIR_ROOM_W : 0;
  const width = Math.max(sum(pubRooms) + extra, sum(privRooms), sum(upRooms) + extra);
  stretch(pubRooms, width - extra);
  stretch(privRooms, width);
  stretch(upRooms, width - extra);
  const pubBand = stairRoom ? [stairRoom, ...pubRooms] : pubRooms;

  const hasHall = (pubBand.length > 0 && privRooms.length > 0) || storeys === 2;
  // Bands from south to north; mirrored puts the private band south.
  const bands: { rooms: Placed[]; depth: number; kind: "public" | "private" }[] = [];
  const P = { rooms: pubBand, depth: pubDepth, kind: "public" as const };
  const Q = { rooms: privRooms, depth: privDepth, kind: "private" as const };
  for (const b of mirrored ? [Q, P] : [P, Q]) if (b.rooms.length) bands.push(b);
  const hallY = hasHall ? bands[0]!.depth : null;

  type Rooms = BuildingSpecification["building"]["storeys"][number]["rooms"];
  type Openings = BuildingSpecification["building"]["storeys"][number]["openings"];
  const gRooms: Rooms = [];
  const gOpenings: Openings = [];
  const uRooms: Rooms = [];
  const uOpenings: Openings = [];
  let publicY = 0;
  let stairs: BuildingSpecification["building"]["stairs"] = [];

  const placeBand = (
    rs: Placed[],
    y: number,
    depth: number,
    towardHall: "north" | "south" | null,
    outside: "south" | "north",
    into: Rooms,
    ops: Openings,
    suffix: string,
  ) => {
    let x = 0;
    rs.forEach((r, i) => {
      const id = r.id + suffix;
      into.push({ id, name: r.name, type: r.type, x, y, width: r.width, depth });
      if (towardHall) {
        const dw = r.type === "bathroom" || r.type === "toilet" ? 760 : 900;
        const off = r.type === "stair" ? r.width - dw - 200 : r100((r.width - dw) / 2);
        ops.push({
          id: `D_${id}`,
          kind: "door",
          room: id,
          side: towardHall,
          offset: off,
          width: dw,
          height: 2100,
        });
      } else if (i > 0) {
        ops.push({
          id: `D_${id}`,
          kind: "door",
          room: id,
          side: "west",
          offset: r100((depth - 900) / 2),
          width: 900,
          height: 2100,
        });
      }
      if (r.type === "garage") {
        const gw = cars >= 2 ? 4800 : 2400;
        ops.push({
          id: `GD_${id}`,
          kind: "door",
          room: id,
          side: outside,
          offset: r100((r.width - gw) / 2),
          width: gw,
          height: 2100,
        });
      } else if (r.type === "bathroom" || r.type === "toilet") {
        ops.push({
          id: `W_${id}`,
          kind: "window",
          room: id,
          side: outside,
          offset: r100((r.width - 800) / 2),
          width: 800,
          height: 600,
          sill: 1500,
        });
      } else if (r.type !== "storage" && r.type !== "stair") {
        const ww = Math.min(2400, r100(r.width * 0.4));
        ops.push({
          id: `W_${id}`,
          kind: "window",
          room: id,
          side: outside,
          offset: r100((r.width - ww) / 2),
          width: ww,
          height: 1200,
          sill: 900,
        });
      }
      x += r.width;
    });
  };

  let y = 0;
  bands.forEach((b, bi) => {
    const towardHall = hasHall ? (bi === 0 ? "north" : "south") : null;
    const outside = bi === 0 ? "south" : "north";
    if (b.kind === "public") publicY = y;
    placeBand(b.rooms, y, b.depth, towardHall, outside, gRooms, gOpenings, "");
    y += b.depth + (bi === 0 && hasHall ? HALL_DEPTH_MM : 0);
  });
  // With only a public band and a hall (two storeys), the hall sits north of the band.
  const hallAt = hallY ?? 0;
  if (hasHall) {
    gRooms.push({
      id: "hall",
      name: "Hall",
      type: "hall",
      x: 0,
      y: hallAt,
      width,
      depth: HALL_DEPTH_MM,
    });
    gOpenings.push({
      id: "D_front",
      kind: "door",
      room: "hall",
      side: "east",
      offset: 250,
      width: 1000,
      height: 2100,
    });
    assumptions.push(
      `Hall ${HALL_DEPTH_MM} mm deep across the full width, front door on its east end`,
    );
  } else {
    gOpenings.push({
      id: "D_front",
      kind: "door",
      room: gRooms[0]!.id,
      side: "west",
      offset: 600,
      width: 1000,
      height: 2100,
    });
  }

  const specStoreys: BuildingSpecification["building"]["storeys"] = [
    { id: "gf", name: "Ground floor", elevation: 0, height, rooms: gRooms, openings: gOpenings },
  ];
  if (storeys === 2 && stairRoom) {
    // Upper floor: landing over the hall, stair room over itself, rooms over the public band.
    const hallNorthOfPublic = hallAt > publicY;
    const towardHall = hallNorthOfPublic ? "north" : "south";
    const outside = hallNorthOfPublic ? "south" : "north";
    placeBand(
      [stairRoom, ...upRooms],
      publicY,
      pubDepth,
      towardHall,
      outside,
      uRooms,
      uOpenings,
      "_1",
    );
    uRooms.push({
      id: "landing",
      name: "Landing",
      type: "hall",
      x: 0,
      y: hallAt,
      width,
      depth: HALL_DEPTH_MM,
    });
    const sx = r100(te / 2 + 100);
    const sy = hallNorthOfPublic
      ? publicY + pubDepth - ti / 2 - DOOR_LANDING - stairLen
      : publicY + ti / 2 + DOOR_LANDING;
    stairs = [
      {
        id: "S1",
        from: "gf",
        to: "l1",
        x: sx,
        y: sy,
        width: STAIR_W,
        length: stairLen,
        direction: hallNorthOfPublic ? "south" : "north",
      },
    ];
    specStoreys.push({
      id: "l1",
      name: "First floor",
      elevation: height + slab,
      height,
      rooms: uRooms,
      openings: uOpenings,
    });
  }
  void STAIR_RULES;
  assumptions.push(`Layout: ${label}`);
  const spec: BuildingSpecification = {
    schemaVersion: "1.0",
    projectType: "architectural",
    name: p.name,
    units: "mm",
    building: {
      name: p.name,
      walls: { exteriorThickness: te, interiorThickness: ti },
      slab: { thickness: slab },
      roof: { kind: "flat", thickness: 250, overhang: 300 },
      storeys: specStoreys,
      stairs,
    },
    requirements: [],
    assumptions,
    unresolvedQuestions: [],
  };
  return { spec, assumptions, label };
}
