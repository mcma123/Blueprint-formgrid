import { describe, expect, it } from "vitest";
import {
  arc3,
  formBuildingExpectation,
  outlineArea,
  outlinePoints,
  parseAnyBuilding,
  parseFormBuilding,
  pathLength,
  polygonArea,
} from "./building-form.js";
import { formPartEnvelope, formPartRecipeSchema, scaleFormOperations } from "./form-part.js";
import { parseDesignSpecification } from "./spec.js";
import { resolveMechanicalComponents } from "./mechanical.js";

const circle = (r: number, c: [number, number] = [0, 0]) => ({
  shape: "circle" as const,
  center: c,
  radius: r,
});
const ring = (r: number) => ({
  start: [r, 0],
  segments: [
    { type: "arc", through: [0, r], to: [-r, 0] },
    { type: "arc", through: [0, -r], to: [r, 0] },
  ],
});
const building = (extra: Record<string, unknown> = {}) => ({
  schemaVersion: "2.0",
  projectType: "architectural",
  name: "Rotunda",
  building: {
    levels: [{ id: "L0", name: "Ground", height: 4 }],
    elements: [
      {
        id: "W",
        role: "wall",
        level: "L0",
        geometry: { type: "wall", path: ring(6), thickness: 0.3, height: 4 },
      },
      {
        id: "D",
        role: "roof",
        level: "L0",
        geometry: { type: "dome", center: [0, 0], base: 4, radius: 6.15, thickness: 0.2 },
      },
    ],
    spaces: [{ id: "H", name: "Hall", level: "L0", outline: circle(5.85) }],
    openings: [{ id: "O", kind: "window", host: "W", distance: 3, width: 1.2, height: 1.5 }],
    ...extra,
  },
});

describe("free-form buildings (2.0)", () => {
  it("measures arcs exactly", () => {
    const a = arc3([1, 0], [0, 1], [-1, 0])!;
    expect(a.r).toBeCloseTo(1, 12);
    expect(a.sweep).toBeCloseTo(Math.PI, 12);
    expect(arc3([1, 0], [0, -1], [-1, 0])!.sweep).toBeCloseTo(-Math.PI, 12);
    expect(arc3([0, 0], [1, 1], [2, 2])).toBeNull();
    expect(pathLength(ring(6) as never)).toBeCloseTo(12 * Math.PI, 9);
    expect(Math.abs(polygonArea(outlinePoints(circle(2), 0.00001)))).toBeCloseTo(4 * Math.PI, 3);
    expect(outlineArea(ring(6) as never)).toBeCloseTo(36 * Math.PI, 9);
    const d = {
      shape: "path" as const,
      start: [0, 0] as [number, number],
      segments: [
        { type: "line" as const, to: [2, 0] as [number, number] },
        {
          type: "arc" as const,
          through: [3, 1] as [number, number],
          to: [2, 2] as [number, number],
        },
        { type: "line" as const, to: [0, 2] as [number, number] },
        { type: "line" as const, to: [0, 0] as [number, number] },
      ],
    };
    expect(outlineArea(d)).toBeCloseTo(4 + Math.PI / 2, 9); // a 2 m square with a half-circle bulge
  });

  it("accepts an authored building and derives what the build must measure", () => {
    const p = parseFormBuilding(building());
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const e = formBuildingExpectation(p.spec);
    expect(e.rooms[0]!.netM2).toBeCloseTo(Math.PI * 5.85 ** 2, 3);
    expect(e.bbox.max[2]).toBeCloseTo(4 + 6.15, 9);
    expect(e.bbox.max[0]).toBeCloseTo(6.15, 2);
    expect(e.freeForm.elements.map((x) => x.id)).toEqual(["W", "D"]);
    expect(parseAnyBuilding(building()).ok).toBe(true);
  });

  it("refuses what cannot be built, with a path to each problem", () => {
    const issues = (b: unknown) => {
      const r = parseFormBuilding(b);
      return r.ok ? [] : r.issues.map((i) => `${i.path}: ${i.message}`);
    };
    expect(
      issues(
        building({
          openings: [{ id: "O", kind: "door", host: "W", distance: 0.1, width: 1, height: 2 }],
        }),
      ).join(),
    ).toMatch(/does not fit/);
    expect(
      issues(
        building({
          openings: [{ id: "O", kind: "door", host: "D", distance: 1, width: 1, height: 2 }],
        }),
      ).join(),
    ).toMatch(/not a wall element/);
    expect(
      issues(
        building({
          openings: [{ id: "O", kind: "window", host: "W", distance: 3, width: 1, height: 3.5 }],
        }),
      ).join(),
    ).toMatch(/taller than/);
    const bow = {
      shape: "path",
      start: [0, 0],
      segments: [
        { type: "line", to: [2, 2] },
        { type: "line", to: [2, 0] },
        { type: "line", to: [0, 2] },
        { type: "line", to: [0, 0] },
      ],
    };
    expect(
      issues(building({ spaces: [{ id: "H", name: "H", level: "L0", outline: bow }] })).join(),
    ).toMatch(/crosses itself/);
    const open = {
      shape: "path",
      start: [0, 0],
      segments: [
        { type: "line", to: [2, 0] },
        { type: "line", to: [2, 2] },
      ],
    };
    expect(
      issues(building({ spaces: [{ id: "H", name: "H", level: "L0", outline: open }] })).join(),
    ).toMatch(/end exactly where it starts/);
    const tight = {
      id: "T",
      role: "wall",
      level: "L0",
      geometry: {
        type: "wall",
        thickness: 1,
        height: 3,
        path: { start: [0.3, 0], segments: [{ type: "arc", through: [0, 0.3], to: [-0.3, 0] }] },
      },
    };
    expect(issues(building({ elements: [tight] })).join()).toMatch(/too tight/);
    const coll = {
      id: "C",
      role: "wall",
      level: "L0",
      geometry: {
        type: "wall",
        thickness: 0.2,
        height: 3,
        path: { start: [0, 0], segments: [{ type: "arc", through: [1, 0], to: [2, 0] }] },
      },
    };
    expect(issues(building({ elements: [coll] })).join()).toMatch(/collinear/);
    const radial = {
      id: "R",
      role: "proxy",
      level: "L0",
      geometry: { type: "revolution", center: [0, 0], profile: circle(1, [0.5, 1]) },
    };
    expect(issues(building({ elements: [radial] })).join()).toMatch(/radius ≥ 0/);
    expect(
      issues(
        building({ elements: [{ ...building().building.elements[0], level: "nope" }] }),
      ).join(),
    ).toMatch(/unknown level/);
    expect(
      issues(
        building({ spaces: [{ id: "W", name: "dup", level: "L0", outline: circle(1) }] }),
      ).join(),
    ).toMatch(/used twice/);
  });
});

describe("free-form parts", () => {
  const knob = [
    {
      op: "revolve",
      profile: {
        shape: "path",
        start: [0, 0],
        segments: [
          { type: "line", to: [20, 0] },
          { type: "arc", through: [24, 10], to: [20, 20] },
          { type: "line", to: [0, 20] },
          { type: "line", to: [0, 0] },
        ],
      },
    },
    { op: "cylinder", base: [0, 0, -1], diameter: 6, height: 15, mode: "cut" },
  ];

  it("parses operations and bounds what they add", () => {
    const r = formPartRecipeSchema.parse({ type: "form", operations: knob });
    const env = formPartEnvelope(r);
    expect(env.max[2]).toBeCloseTo(20.01, 6);
    expect(env.max[0]).toBeGreaterThan(24);
    expect(env.min[2]).toBeCloseTo(-0.01, 6); // the cut cylinder adds nothing
  });

  it("refuses a first cut, self-crossing profiles and bad planes", () => {
    const bad = (ops: unknown[]) => {
      const r = formPartRecipeSchema.safeParse({ type: "form", operations: ops });
      return r.success ? "" : r.error.issues.map((i) => i.message).join("; ");
    };
    expect(bad([{ op: "box", corner: [0, 0, 0], size: [1, 1, 1], mode: "cut" }])).toMatch(
      /first operation must create/,
    );
    expect(
      bad([
        {
          op: "extrude",
          profile: {
            shape: "path",
            start: [0, 0],
            segments: [
              { type: "line", to: [2, 2] },
              { type: "line", to: [2, 0] },
              { type: "line", to: [0, 2] },
              { type: "line", to: [0, 0] },
            ],
          },
          distance: 1,
        },
      ]),
    ).toMatch(/crosses itself/);
    expect(
      bad([
        {
          op: "extrude",
          plane: { xDir: [1, 0, 0], yDir: [1, 1, 0] },
          profile: { shape: "circle", center: [0, 0], radius: 1 },
          distance: 1,
        },
      ]),
    ).toMatch(/perpendicular/);
    expect(bad([{ op: "torus", center: [0, 0, 0], major: 2, minor: 3 }])).toMatch(
      /less than major/,
    );
  });

  it("scales lengths but not angles or directions when units are not mm", () => {
    const ops = scaleFormOperations(
      [
        {
          op: "extrude",
          plane: { origin: [1, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0] },
          profile: circle(2),
          distance: 3,
          taper: 5,
        },
      ],
      10,
    ) as {
      plane: { origin: number[]; xDir: number[] };
      profile: { radius: number };
      distance: number;
      taper: number;
    }[];
    expect(ops[0]!.plane.origin).toEqual([10, 0, 0]);
    expect(ops[0]!.plane.xDir).toEqual([1, 0, 0]);
    expect(ops[0]!.profile.radius).toBe(20);
    expect([ops[0]!.distance, ops[0]!.taper]).toEqual([30, 5]);
  });

  it("resolves a form component through the normal mechanical path", () => {
    const spec = parseDesignSpecification({
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Knob",
      units: "cm",
      components: [{ id: "part", type: "form", form: { operations: knob } }],
    });
    expect(spec.ok).toBe(true);
    if (!spec.ok) return;
    const r = resolveMechanicalComponents(spec.spec);
    expect(r.ok).toBe(true);
    if (r.ok && r.components[0]!.recipe.type === "form")
      expect(r.components[0]!.recipe.operations[1]).toMatchObject({ op: "cylinder", diameter: 60 });
    const missing = parseDesignSpecification({
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "K",
      units: "mm",
      components: [{ id: "part", type: "form" }],
    });
    expect(missing.ok && resolveMechanicalComponents(missing.spec).ok).toBe(false);
  });
});
