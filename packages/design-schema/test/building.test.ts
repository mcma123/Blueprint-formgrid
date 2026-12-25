import { describe, expect, it } from "vitest";
import singleRoom from "../fixtures/buildings/single-room.json" with { type: "json" };
import openings from "../fixtures/buildings/single-storey-openings.json" with { type: "json" };
import house from "../fixtures/buildings/three-bedroom-house.json" with { type: "json" };
import {
  expectedBuildingAreas,
  parseBuildingSpecification,
  type BuildingSpecification,
} from "../src/index.js";

const FIXTURES: Record<string, unknown> = {
  "single-room.json": singleRoom,
  "single-storey-openings.json": openings,
  "three-bedroom-house.json": house,
};
/** A fresh deep copy each time, so tests can edit it. */
const fixture = (name: string): unknown => JSON.parse(JSON.stringify(FIXTURES[name])) as unknown;
const parsed = (name: string): BuildingSpecification => {
  const r = parseBuildingSpecification(fixture(name));
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
};

describe("multi-storey buildings (Phase 4)", () => {
  const twoStorey = () => {
    const s = fixture("single-room.json") as BuildingSpecification;
    s.building.storeys.push({
      id: "l1",
      name: "First floor",
      elevation: 2900,
      height: 2700,
      rooms: [
        { id: "up", name: "Upper room", type: "bedroom", x: 0, y: 0, width: 5000, depth: 4000 },
      ],
      openings: [],
    });
    s.building.stairs = [
      {
        id: "S1",
        from: "gf",
        to: "l1",
        x: 300,
        y: 300,
        width: 1000,
        length: 3600,
        direction: "north",
      },
    ];
    return s;
  };

  it("accepts a stacked storey with a stair, and the void reduces the upper room", () => {
    const r = parseBuildingSpecification(twoStorey());
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(expectedBuildingAreas(r.spec).rooms.map((x) => [x.id, x.netM2]));
    expect(by.room).toBeCloseTo(18.24, 9);
    // 16 risers of 181 mm; the 1.0 × 3.6 m void sits fully inside the upper room's net area.
    expect(by.up).toBeCloseTo(18.24 - 3.6, 9);
  });

  it("enforces stacking, support and stair rules", () => {
    const high = twoStorey();
    high.building.storeys[1]!.elevation = 3100;
    expect(issues(high)).toContain("must sit at elevation 2900");
    const over = twoStorey();
    over.building.storeys[1]!.rooms[0]!.width = 6000;
    expect(issues(over)).toContain("not fully over the storey below");
    const short = twoStorey();
    short.building.stairs[0]!.length = 3000;
    expect(issues(short)).toContain("16 risers need a run of at least 3.52 m");
    const narrow = twoStorey();
    narrow.building.stairs[0]!.width = 700;
    expect(issues(narrow)).toContain("at least 0.8 m wide");
    const outside = twoStorey();
    outside.building.stairs[0]!.x = 4500;
    expect(issues(outside)).toContain("must lie inside one room");
  });
});

describe("building specification", () => {
  it("accepts the three reference fixtures", () => {
    for (const f of ["single-room.json", "single-storey-openings.json", "three-bedroom-house.json"])
      expect(parseBuildingSpecification(fixture(f)).ok).toBe(true);
  });

  it("computes net areas inside centred walls (hand-checked)", () => {
    const room = expectedBuildingAreas(parsed("single-room.json"));
    expect(room.rooms[0]!.grossM2).toBeCloseTo(20, 12);
    expect(room.rooms[0]!.netM2).toBeCloseTo(4.8 * 3.8, 12);
    expect(room.envelope).toEqual({ minX: -0.1, minY: -0.1, maxX: 5.1, maxY: 4.1 });
    const house = expectedBuildingAreas(parsed("three-bedroom-house.json"));
    const by = Object.fromEntries(house.rooms.map((r) => [r.id, r.netM2]));
    // garage: south/west exterior (230/2), north/east interior (110/2)
    expect(by.garage).toBeCloseTo((6.4 - 0.17) * (6.0 - 0.17), 9);
    // hall: west/east exterior, south/north interior along its whole length
    expect(by.hall).toBeCloseTo((15.4 - 0.23) * (1.5 - 0.11), 9);
    // Same values the IfcOpenShell worker measured from the IFC geometry (test_build.py run).
    expect(by.living).toBeCloseTo(28.509, 3);
    expect(by.bed2).toBeCloseTo(18.499, 3);
    expect(house.rooms).toHaveLength(8);
  });

  it("rejects overlaps, gaps, bad openings and multi-storey input", () => {
    const base = fixture("single-storey-openings.json") as BuildingSpecification;
    const clone = () => JSON.parse(JSON.stringify(base)) as BuildingSpecification;
    const st = (s: BuildingSpecification) => s.building.storeys[0]!;

    const overlap = clone();
    st(overlap).rooms[1]!.x = 5000;
    expect(issues(overlap)).toContain("overlap");

    const gap = clone();
    st(gap).rooms[1]!.x = 7000;
    expect(issues(gap)).toContain("connected footprint");

    const past = clone();
    st(past).openings[0]!.offset = 5500;
    expect(issues(past)).toContain("runs past the end");

    const tall = clone();
    st(tall).openings[2]!.height = 2500;
    expect(issues(tall)).toContain("taller than the storey");

    const clash = clone();
    st(clash).openings[2]!.offset = 1000;
    expect(issues(clash)).toContain("overlap on the same wall");

    const two = clone();
    two.building.storeys.push({ ...st(two), id: "l1", name: "Level 1", elevation: 3000 });
    expect(issues(two)).toContain("used on more than one storey");
    expect(issues(two)).toContain("must sit at elevation 2900");

    const walls = clone();
    walls.building.walls.interiorThickness = 300;
    expect(issues(walls)).toContain("not be thicker");
  });

  it("finds an opening on a shared wall referenced from both rooms", () => {
    const s = fixture("single-storey-openings.json") as BuildingSpecification;
    // D2 is on the studio's east side (y 1.5–2.3 m); the same wall seen from the bath's west side.
    s.building.storeys[0]!.openings.push({
      id: "D9",
      kind: "door",
      room: "bath",
      side: "west",
      offset: 1800,
      width: 800,
      height: 2100,
    });
    expect(issues(s)).toContain("openings D2 and D9 overlap on the same wall");
  });
});

function issues(s: unknown): string {
  const r = parseBuildingSpecification(s);
  return r.ok ? "" : r.issues.map((i) => i.message).join(" | ");
}
