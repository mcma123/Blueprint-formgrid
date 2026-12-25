import { z } from "zod";
import { ROOM_TYPES, type BuildingSpecification } from "./building.js";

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
});
export const roomProgrammeSchema = z.object({
  name: z.string().min(1).max(120),
  rooms: z.array(programmeRoomSchema).min(1).max(30),
  storeyHeightMm: z.number().min(2200).max(6000).nullable(),
  exteriorWallMm: z.number().min(100).max(600).nullable(),
  interiorWallMm: z.number().min(50).max(300).nullable(),
  garageCars: z.number().int().min(0).max(3).nullable(),
});
export type RoomProgramme = z.infer<typeof roomProgrammeSchema>;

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
  const assumptions: string[] = ["Single storey; rooms dimensioned to wall centrelines; flat roof"];
  const te = p.exteriorWallMm ?? 230;
  const ti = p.interiorWallMm ?? 110;
  const height = p.storeyHeightMm ?? 2700;
  if (p.exteriorWallMm === null) assumptions.push(`Exterior walls ${te} mm`);
  if (p.interiorWallMm === null) assumptions.push(`Interior walls ${ti} mm`);
  if (p.storeyHeightMm === null) assumptions.push(`Storey height ${height} mm`);

  const rooms = p.rooms.filter((r) => r.type !== "hall");
  const cars = p.garageCars ?? (rooms.some((r) => r.type === "garage") ? 1 : 0);
  const programmeRooms = rooms.map((r) =>
    r.type === "garage" && r.areaM2 === null ? { ...r, areaM2: cars >= 2 ? 36 : 18 } : r,
  );
  const pub = programmeRooms.filter((r) => !PRIVATE.has(r.type));
  const priv = programmeRooms.filter((r) => PRIVATE.has(r.type));
  if (reversed) {
    pub.reverse();
    priv.reverse();
  }
  const pubDepth = pub.some((r) => r.type === "garage") ? 6000 : 5000;
  const privDepth = 4000;
  const ids = new Map<string, number>();
  const pubRooms = band(pub, pubDepth, ids, assumptions);
  const privRooms = band(priv, privDepth, ids, assumptions);
  const garage = pubRooms.find((r) => r.type === "garage");
  if (garage && cars >= 2) garage.width = Math.max(garage.width, 6000);
  const width = Math.max(
    pubRooms.reduce((a, r) => a + r.width, 0),
    privRooms.reduce((a, r) => a + r.width, 0),
  );
  stretch(pubRooms, width);
  stretch(privRooms, width);

  const hasBoth = pubRooms.length > 0 && privRooms.length > 0;
  const bands: { rooms: Placed[]; depth: number; kind: "public" | "private" }[] = [];
  const first = mirrored
    ? { rooms: privRooms, depth: privDepth, kind: "private" as const }
    : { rooms: pubRooms, depth: pubDepth, kind: "public" as const };
  const second = mirrored
    ? { rooms: pubRooms, depth: pubDepth, kind: "public" as const }
    : { rooms: privRooms, depth: privDepth, kind: "private" as const };
  if (first.rooms.length) bands.push(first);
  if (second.rooms.length) bands.push(second);

  const specRooms: BuildingSpecification["building"]["storeys"][number]["rooms"] = [];
  const openings: BuildingSpecification["building"]["storeys"][number]["openings"] = [];
  let y = 0;
  const hallY = hasBoth ? first.depth : null;
  bands.forEach((b, bi) => {
    let x = 0;
    for (const r of b.rooms) {
      specRooms.push({
        id: r.id,
        name: r.name,
        type: r.type,
        x,
        y,
        width: r.width,
        depth: b.depth,
      });
      const towardHall = bi === 0 ? "north" : "south";
      const outside = bi === 0 ? "south" : "north";
      if (hallY !== null) {
        const dw = r.type === "bathroom" || r.type === "toilet" ? 760 : 900;
        openings.push({
          id: `D_${r.id}`,
          kind: "door",
          room: r.id,
          side: towardHall,
          offset: r100((r.width - dw) / 2),
          width: dw,
          height: 2100,
        });
      } else if (x > 0) {
        // One band, no hall: each room opens into its western neighbour.
        openings.push({
          id: `D_${r.id}`,
          kind: "door",
          room: r.id,
          side: "west",
          offset: r100((b.depth - 900) / 2),
          width: 900,
          height: 2100,
        });
      }
      if (r.type === "garage") {
        const gw = cars >= 2 ? 4800 : 2400;
        openings.push({
          id: `GD_${r.id}`,
          kind: "door",
          room: r.id,
          side: outside,
          offset: r100((r.width - gw) / 2),
          width: gw,
          height: 2100,
        });
      } else if (r.type === "bathroom" || r.type === "toilet") {
        openings.push({
          id: `W_${r.id}`,
          kind: "window",
          room: r.id,
          side: outside,
          offset: r100((r.width - 800) / 2),
          width: 800,
          height: 600,
          sill: 1500,
        });
      } else if (r.type !== "storage") {
        const ww = Math.min(2400, r100(r.width * 0.4));
        openings.push({
          id: `W_${r.id}`,
          kind: "window",
          room: r.id,
          side: outside,
          offset: r100((r.width - ww) / 2),
          width: ww,
          height: 1200,
          sill: 900,
        });
      }
      x += r.width;
    }
    y += b.depth + (bi === 0 && hasBoth ? HALL_DEPTH_MM : 0);
  });
  if (hallY !== null) {
    specRooms.push({
      id: "hall",
      name: "Hall",
      type: "hall",
      x: 0,
      y: hallY,
      width,
      depth: HALL_DEPTH_MM,
    });
    openings.push({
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
    // One band only: the front door goes into the first room on the south side.
    const r0 = specRooms[0]!;
    openings.push({
      id: "D_front",
      kind: "door",
      room: r0.id,
      side: "west",
      offset: 600,
      width: 1000,
      height: 2100,
    });
  }
  assumptions.push(`Layout: ${label}`);
  const spec: BuildingSpecification = {
    schemaVersion: "1.0",
    projectType: "architectural",
    name: p.name,
    units: "mm",
    building: {
      name: p.name,
      walls: { exteriorThickness: te, interiorThickness: ti },
      slab: { thickness: 200 },
      roof: { kind: "flat", thickness: 250, overhang: 300 },
      storeys: [
        { id: "gf", name: "Ground floor", elevation: 0, height, rooms: specRooms, openings },
      ],
    },
    requirements: [],
    assumptions,
    unresolvedQuestions: [],
  };
  return { spec, assumptions, label };
}
