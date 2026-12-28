import { describe, expect, it } from "vitest";
import openings from "../fixtures/buildings/single-storey-openings.json" with { type: "json" };
import {
  addOpening,
  addRoom,
  defaultGrid,
  deleteOpening,
  deleteRoom,
  moveRoom,
  parseBuildingSpecification,
  resizeRoom,
  setOpening,
  setRoom,
  setStoreyHeight,
  snap,
  uniqueElementId,
  validateBuildingEdit,
  type BuildingSpecification,
} from "../src/index.js";

function base(): BuildingSpecification {
  const r = parseBuildingSpecification(openings);
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}
const gf = (s: BuildingSpecification) => s.building.storeys[0]!;
const room = (s: BuildingSpecification, id: string) => gf(s).rooms.find((r) => r.id === id)!;
const opening = (s: BuildingSpecification, id: string) => gf(s).openings.find((o) => o.id === id)!;

describe("building edits (Phase 8)", () => {
  it("snaps to a 50 mm grid in the spec's units", () => {
    const s = base();
    expect(defaultGrid(s)).toBeCloseTo(50);
    expect(snap(1234, 50)).toBe(1250);
    expect(snap(1.234, 0)).toBe(1.234);
    expect(() => snap(Number.NaN, 50)).toThrow();
  });

  it("never changes its input", () => {
    const s = base();
    const before = JSON.stringify(s);
    resizeRoom(s, "gf", "studio", "north", 5000);
    deleteRoom(s, "gf", "bath");
    expect(JSON.stringify(s)).toBe(before);
  });

  it("drags the north edge and stays valid", () => {
    const s = resizeRoom(base(), "gf", "studio", "north", 4520);
    expect(room(s, "studio").depth).toBe(4500);
    expect(validateBuildingEdit(s).ok).toBe(true);
  });

  it("drags the west edge and keeps doors where they are in the building", () => {
    const s0 = base();
    const d1 = opening(s0, "D1");
    const s = resizeRoom(s0, "gf", "studio", "west", -500);
    expect(room(s, "studio").x).toBe(-500);
    expect(room(s, "studio").width).toBe(6500);
    expect(opening(s, "D1").offset).toBe(d1.offset + 500);
  });

  it("refuses an overlap with the backend's own check, mapped to the room", () => {
    const s = resizeRoom(base(), "gf", "studio", "east", 7000);
    const check = validateBuildingEdit(s);
    expect(check.ok).toBe(false);
    expect(Object.keys(check.byElement).some((k) => k === "studio" || k === "bath")).toBe(true);
  });

  it("refuses an opening running past the end of its wall", () => {
    const s = setOpening(base(), "gf", "D1", { offset: 5500 });
    const check = validateBuildingEdit(s);
    expect(check.ok).toBe(false);
    expect(check.byElement.D1?.length).toBeGreaterThan(0);
  });

  it("moves a room with its openings (offsets are relative)", () => {
    const s0 = base();
    const s = moveRoom(deleteRoom(s0, "gf", "bath"), "gf", "studio", { x: 1012, y: 0 });
    expect(room(s, "studio").x).toBe(1000);
    expect(opening(s, "D1").offset).toBe(opening(s0, "D1").offset);
  });

  it("deleting a room removes its doors and windows", () => {
    const s0 = base();
    const onStudio = gf(s0).openings.filter((o) => o.room === "studio").length;
    expect(onStudio).toBeGreaterThan(0);
    const s = deleteRoom(s0, "gf", "studio");
    expect(gf(s).rooms.map((r) => r.id)).toEqual(["bath"]);
    expect(gf(s).openings.some((o) => o.room === "studio")).toBe(false);
  });

  it("adds a room and an opening with fresh ids", () => {
    const s0 = base();
    const a = addRoom(s0, "gf", {
      name: "Store",
      type: "storage",
      x: 0,
      y: 4000,
      width: 2000,
      depth: 2000,
    });
    expect(a.id).toBe(uniqueElementId(s0, "room"));
    const b = addOpening(a.spec, "gf", {
      kind: "window",
      room: a.id,
      side: "north",
      offset: 500,
      width: 1000,
      height: 1200,
      sill: 900,
    });
    expect(validateBuildingEdit(b.spec).ok).toBe(true);
    expect(gf(b.spec).openings.find((o) => o.id === b.id)?.sill).toBe(900);
    expect(gf(deleteOpening(b.spec, "gf", b.id)).openings.some((o) => o.id === b.id)).toBe(false);
  });

  it("sets exact room values, names, types and storey height", () => {
    const s = setStoreyHeight(
      setRoom(base(), "gf", "bath", { name: "  Wet room ", type: "toilet", depth: 3000 }),
      "gf",
      3000,
    );
    expect(room(s, "bath")).toMatchObject({ name: "Wet room", type: "toilet", depth: 3000 });
    expect(gf(s).height).toBe(3000);
    expect(() => setRoom(base(), "gf", "bath", { type: "ballroom" as never })).toThrow();
    expect(() => setRoom(base(), "gf", "nope", {})).toThrow();
  });
});
