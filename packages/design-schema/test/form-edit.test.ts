import { describe, expect, it } from "vitest";
import singleRoom from "../fixtures/buildings/single-room.json" with { type: "json" };
import singleRoomForm from "../fixtures/buildings-converted/single-room.json" with { type: "json" };
import singleStoreyOpenings from "../fixtures/buildings/single-storey-openings.json" with { type: "json" };
import singleStoreyOpeningsForm from "../fixtures/buildings-converted/single-storey-openings.json" with { type: "json" };
import threeBedroomHouse from "../fixtures/buildings/three-bedroom-house.json" with { type: "json" };
import threeBedroomHouseForm from "../fixtures/buildings-converted/three-bedroom-house.json" with { type: "json" };
import twoStoreyHouse from "../fixtures/buildings/two-storey-house.json" with { type: "json" };
import twoStoreyHouseForm from "../fixtures/buildings-converted/two-storey-house.json" with { type: "json" };
import { parseFormBuilding, type FormBuildingSpecification } from "../src/building-form.js";
import { buildingToForm } from "../src/building-convert.js";
import { expectedBuildingAreas, parseBuildingSpecification } from "../src/building.js";
import { formBuildingExpectation } from "../src/building-form.js";
import {
  addFormOpening,
  addFromTemplate,
  deleteElement,
  describeFormChanges,
  duplicateElement,
  moveElement,
  setArcThrough,
  setPathPoint,
  toggleSegment,
  updateElement,
  validateFormEdit,
  FORM_TEMPLATES,
} from "../src/form-building-edit.js";
import { applyComponentEdits } from "../src/edit.js";
import { parseDesignSpecification } from "../src/spec.js";

const circle = (r: number) => ({
  shape: "circle" as const,
  center: [0, 0] as [number, number],
  radius: r,
});
function rotunda(): FormBuildingSpecification {
  const r = parseFormBuilding({
    schemaVersion: "2.0",
    projectType: "architectural",
    name: "Rotunda",
    building: {
      levels: [{ id: "L0", name: "Ground", height: 4 }],
      elements: [
        {
          id: "W1",
          role: "wall",
          level: "L0",
          geometry: {
            type: "wall",
            thickness: 0.3,
            height: 4,
            path: {
              start: [6, 0],
              segments: [
                { type: "arc", through: [0, 6], to: [-6, 0] },
                { type: "arc", through: [0, -6], to: [6, 0] },
              ],
            },
          },
        },
        {
          id: "R1",
          role: "roof",
          level: "L0",
          geometry: { type: "dome", center: [0, 0], base: 4, radius: 6.15, thickness: 0.2 },
          cuts: [{ type: "extrusion", outline: circle(1), base: 9, height: 2 }],
        },
      ],
      spaces: [{ id: "H", name: "Hall", level: "L0", outline: circle(5.85) }],
      openings: [{ id: "D1", kind: "door", host: "W1", distance: 2, width: 1, height: 2.1 }],
    },
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

describe("manual editing of free-form buildings", () => {
  it("moves an element with its arcs and cuts; its openings stay on it", () => {
    const s = moveElement(rotunda(), "R1", 2, -1);
    const d = s.building.elements[1]!;
    expect(d.geometry).toMatchObject({ center: [2, -1] });
    expect(d.cuts![0]).toMatchObject({ outline: { center: [2, -1] } });
    const w = moveElement(rotunda(), "W1", 1, 0).building.elements[0]!;
    expect(w.geometry.type === "wall" && w.geometry.path.segments[0]).toMatchObject({
      through: [1, 6],
      to: [-5, 0],
    });
    expect(validateFormEdit(moveElement(rotunda(), "W1", 1, 0)).ok).toBe(true);
  });

  it("duplicates with fresh ids, copying the openings a wall hosts", () => {
    const { spec, id } = duplicateElement(rotunda(), "W1", 20, 0);
    expect(id).toBe("W2");
    expect(spec.building.openings.map((o) => o.host)).toEqual(["W1", "W2"]);
    expect(new Set(spec.building.openings.map((o) => o.id)).size).toBe(2);
    expect(validateFormEdit(spec).ok).toBe(true);
  });

  it("deletes an element with its openings", () => {
    const s = deleteElement(rotunda(), "W1");
    expect(s.building.openings).toHaveLength(0);
    expect(validateFormEdit(s).ok).toBe(true);
  });

  it("reshapes paths: move a point, bend an arc, toggle straight/arc", () => {
    const base = rotunda();
    const g = base.building.elements[0]!.geometry;
    if (g.type !== "wall") throw 0;
    expect(setPathPoint(g.path, 0, [7, 0]).start).toEqual([7, 0]);
    expect(setArcThrough(g.path, 0, [0, 7]).segments[0]).toMatchObject({ through: [0, 7] });
    const straight = toggleSegment(g.path, 0);
    expect(straight.segments[0]!.type).toBe("line");
    expect(toggleSegment(straight, 0).segments[0]!.type).toBe("arc");
  });

  it("maps validation problems to the element at fault, and adds from every template", () => {
    let s = updateElement(rotunda(), "R1", (e) => ({
      ...e,
      geometry: { ...e.geometry, thickness: 9 } as typeof e.geometry,
    }));
    const c = validateFormEdit(s);
    expect(c.ok).toBe(false);
    expect([...c.byId.keys()]).toEqual(["R1"]);
    s = rotunda();
    for (const t of FORM_TEMPLATES) s = addFromTemplate(s, t.id, "L0", [20, 20]).spec;
    expect(validateFormEdit(s)).toMatchObject({ ok: true });
    const withWindow = addFormOpening(s, "W1", "window").spec;
    expect(validateFormEdit(withWindow).ok).toBe(true);
    expect(describeFormChanges(rotunda(), withWindow)).toMatch(
      /added elements .*added openings O1/,
    );
  });
});

describe("openings and corners", () => {
  it("refuses an opening across a corner, allows one across a smooth joint, and places new ones safely", () => {
    const conv = parseFormBuilding(
      buildingToForm((parseBuildingSpecification(singleStoreyOpenings) as unknown as { spec: never }).spec),
    );
    if (!conv.ok) throw 0;
    const ring = conv.spec.building.elements.find((e) => e.id.includes("EW"))!;
    // A wall around a 8.4 × 4 m rectangle: the corner at 12.4 m along it.
    const atCorner = {
      ...conv.spec,
      building: {
        ...conv.spec.building,
        openings: [
          {
            id: "X1",
            kind: "window" as const,
            host: ring.id,
            distance: 12.4,
            width: 1.2,
            height: 1,
          },
        ],
      },
    };
    expect(validateFormEdit(atCorner).issues.join()).toMatch(/spans a corner/);
    const placed = addFormOpening(conv.spec, ring.id, "window").spec;
    expect(validateFormEdit(placed).ok).toBe(true);
    // A circle drawn as two arcs has smooth joints: an opening across one is fine.
    const round = addFormOpening(rotunda(), "W1", "window").spec;
    const across = {
      ...round,
      building: {
        ...round.building,
        openings: [{ ...round.building.openings.at(-1)!, distance: 6 * Math.PI }],
      },
    };
    expect(validateFormEdit(across).ok).toBe(true);
  });
});

describe("Make free-form", () => {
  const cases: [string, unknown, unknown][] = [
    ["single-room", singleRoom, singleRoomForm],
    ["single-storey-openings", singleStoreyOpenings, singleStoreyOpeningsForm],
    ["three-bedroom-house", threeBedroomHouse, threeBedroomHouseForm],
    ["two-storey-house", twoStoreyHouse, twoStoreyHouseForm],
  ];
  for (const [name, v1, golden] of cases) {
    it(`converts ${name} to an equivalent free-form building (golden file, same room areas)`, () => {
      const p = parseBuildingSpecification(v1);
      if (!p.ok) throw new Error("fixture");
      const form = buildingToForm(p.spec);
      expect(form).toEqual(golden);
      const q = parseFormBuilding(form);
      expect(q.ok).toBe(true);
      if (!q.ok) return;
      const a = new Map(expectedBuildingAreas(p.spec).rooms.map((r) => [r.id, r.netM2]));
      for (const r of formBuildingExpectation(q.spec).rooms)
        expect(r.netM2).toBeCloseTo(a.get(r.id)!, 9);
      const n1 = p.spec.building.storeys.reduce((s, st) => s + st.openings.length, 0);
      expect(q.spec.building.openings).toHaveLength(n1);
    });
  }
});

describe("free-form part edits", () => {
  it("replaces a form part's operations, and refuses them on a fixed-type part", () => {
    const p = parseDesignSpecification({
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "K",
      units: "mm",
      components: [
        {
          id: "part",
          type: "form",
          form: { operations: [{ op: "box", corner: [0, 0, 0], size: [1, 1, 1] }] },
        },
        { id: "b", type: "box", parameters: { length: 1, width: 1, height: 1 } },
      ],
    });
    if (!p.ok) throw 0;
    const next = applyComponentEdits(p.spec, [
      {
        componentId: "part",
        op: "form",
        operations: [{ op: "sphere", center: [0, 0, 0], diameter: 5 }],
      },
    ]);
    expect(next.components[0]!.form!.operations).toEqual([
      { op: "sphere", center: [0, 0, 0], diameter: 5 },
    ]);
    expect(() =>
      applyComponentEdits(p.spec, [{ componentId: "b", op: "form", operations: [] }]),
    ).toThrow(/not a free-form part/);
  });
});
