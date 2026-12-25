import { describe, expect, it } from "vitest";
import {
  expectedBuildingAreas,
  parseBuildingSpecification,
  programmeLayouts,
  type RoomProgramme,
} from "../src/index.js";

const house: RoomProgramme = {
  name: "Three-bedroom modern house",
  rooms: [
    { name: "Living room", type: "living", areaM2: 28 },
    { name: "Kitchen and dining", type: "kitchen", areaM2: 20 },
    { name: "Double garage", type: "garage", areaM2: null },
    { name: "Main bedroom", type: "bedroom", areaM2: 16 },
    { name: "Bedroom 2", type: "bedroom", areaM2: null },
    { name: "Bedroom 3", type: "bedroom", areaM2: null },
    { name: "Bathroom", type: "bathroom", areaM2: null },
  ],
  storeyHeightMm: null,
  exteriorWallMm: null,
  interiorWallMm: null,
  garageCars: 2,
};

describe("room programme → floor plan", () => {
  it("lays out a valid house, and every alternative is valid too", () => {
    const layouts = programmeLayouts(house);
    expect(layouts).toHaveLength(3);
    for (const l of layouts) {
      const r = parseBuildingSpecification(l.spec);
      expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    }
  });

  it("follows the rules: garage 6 m deep, hall across the width, doors to the hall, defaults reported", () => {
    const { spec, assumptions } = programmeLayouts(house)[0]!;
    const st = spec.building.storeys[0]!;
    const garage = st.rooms.find((r) => r.type === "garage")!;
    expect(garage.depth).toBe(6000);
    expect(garage.width).toBeGreaterThanOrEqual(6000);
    const hall = st.rooms.find((r) => r.id === "hall")!;
    const width = Math.max(...st.rooms.map((r) => r.x + r.width));
    expect(hall.width).toBe(width);
    for (const r of st.rooms.filter((x) => x.id !== "hall"))
      expect(st.openings.some((o) => o.room === r.id && o.kind === "door")).toBe(true);
    expect(st.openings.find((o) => o.id.startsWith("GD_"))!.width).toBe(4800);
    expect(assumptions.join(" ")).toContain("Bedroom 2: 12 m² (default for a bedroom)");
    expect(assumptions.join(" ")).toContain("Exterior walls 230 mm");
    // Areas are roughly what was asked (rooms stretch to close the footprint, never shrink).
    const living = expectedBuildingAreas(spec).rooms.find((r) => r.name === "Living room")!;
    expect(living.grossM2).toBeGreaterThanOrEqual(28 - 0.5);
  });

  it("lays out two storeys: stair room, landing over the hall, bedrooms upstairs", () => {
    for (const l of programmeLayouts({ ...house, storeys: 2 })) {
      const r = parseBuildingSpecification(l.spec);
      expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
      if (!r.ok) continue;
      const [gf, l1] = r.spec.building.storeys;
      expect(l1!.elevation).toBe(2900);
      expect(gf!.rooms.filter((x) => x.type === "bedroom")).toHaveLength(0);
      expect(l1!.rooms.filter((x) => x.type === "bedroom")).toHaveLength(3);
      expect(gf!.rooms.find((x) => x.type === "garage")).toBeDefined();
      expect(r.spec.building.stairs).toHaveLength(1);
      expect(r.spec.building.stairs[0]!.length).toBe(16 * 250);
      for (const room of l1!.rooms.filter((x) => x.type !== "hall"))
        expect(l1!.openings.some((o) => o.room === room.id && o.kind === "door")).toBe(true);
    }
  });

  it("is deterministic", () => {
    expect(JSON.stringify(programmeLayouts(house))).toBe(JSON.stringify(programmeLayouts(house)));
  });

  it("connects rooms through each other when there is no hall", () => {
    const studio = programmeLayouts({
      ...house,
      rooms: [
        { name: "Studio", type: "living", areaM2: 30 },
        { name: "Kitchen", type: "kitchen", areaM2: 10 },
      ],
      garageCars: null,
    })[0]!;
    expect(parseBuildingSpecification(studio.spec).ok).toBe(true);
    expect(
      studio.spec.building.storeys[0]!.openings.some(
        (o) => o.side === "west" && o.kind === "door" && o.room !== "living1",
      ),
    ).toBe(true);
  });
});
