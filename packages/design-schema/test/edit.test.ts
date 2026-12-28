import { describe, expect, it } from "vitest";
import {
  applyComponentEdits,
  applyParameterEdits,
  describeComponentEdits,
  changeImpact,
  componentMaterial,
  diffSpecifications,
  parseDesignSpecification,
  resolveMechanicalComponents,
} from "../src/index.js";

function spec(component: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  const r = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "Test",
    units: "mm",
    components: [component],
    ...extra,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

const shaft = spec({ id: "part", type: "cylinder", parameters: { diameter: 20, height: 80 } });
const plate = spec({
  id: "part",
  type: "plate",
  parameters: { length: 100, width: 60, thickness: 5 },
});

describe("diffSpecifications", () => {
  it("reports a value change in place (increase shaft diameter by 15 mm)", () => {
    const next = applyParameterEdits(shaft, [{ key: "diameter", value: 35 }]);
    const r = diffSpecifications(shaft, next);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.diff.changed).toEqual([{ key: "diameter", group: "body", from: 20, to: 35 }]);
    expect(r.diff.addedGroups).toEqual([]);
    expect(r.diff.empty).toBe(false);
  });

  it("reports a whole added feature group (add four mounting holes)", () => {
    const next = applyParameterEdits(plate, [
      { key: "holeDiameter", value: 4 },
      { key: "holeSpacingX", value: 80 },
      { key: "holeSpacingY", value: 40 },
    ]);
    const r = diffSpecifications(plate, next);
    expect(r.ok && r.diff.addedGroups).toEqual(["holes"]);
    expect(r.ok && r.diff.changed).toEqual([]);
    expect(r.ok && r.diff.all.map((c) => c.key).sort()).toEqual([
      "holeDiameter",
      "holeSpacingX",
      "holeSpacingY",
    ]);
  });

  it("reports a removed group and a type change", () => {
    const holed = applyParameterEdits(plate, [
      { key: "holeDiameter", value: 4 },
      { key: "holeSpacingX", value: 80 },
      { key: "holeSpacingY", value: 40 },
    ]);
    const back = applyParameterEdits(holed, [
      { key: "holeDiameter", value: null },
      { key: "holeSpacingX", value: null },
      { key: "holeSpacingY", value: null },
    ]);
    const r = diffSpecifications(holed, back);
    expect(r.ok && r.diff.removedGroups).toEqual(["holes"]);
    const t = diffSpecifications(plate, shaft);
    expect(t.ok && t.diff.typeChanged).toBe(true);
  });

  it("is empty for identical specs and refuses a different component id", () => {
    const r = diffSpecifications(plate, JSON.parse(JSON.stringify(plate)) as typeof plate);
    expect(r.ok && r.diff.empty).toBe(true);
    const other = spec({
      id: "other",
      type: "plate",
      parameters: { length: 1, width: 1, thickness: 1 },
    });
    const bad = diffSpecifications(plate, other);
    expect(bad.ok).toBe(false);
  });

  it("refuses a proposal that no longer resolves, with the reason", () => {
    const broken = applyParameterEdits(plate, [{ key: "holeDiameter", value: 4 }]);
    const r = diffSpecifications(plate, broken);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/holeSpacingX/);
  });
});

describe("applyParameterEdits (unit-aware, 2.2.2)", () => {
  it("converts metres typed by the user into the spec's millimetres", () => {
    const next = applyParameterEdits(plate, [{ key: "length", value: 0.125, unit: "m" }]);
    expect(next.components[0]!.parameters.length).toBe(125);
    const r = resolveMechanicalComponents(next);
    expect(r.ok && r.components[0]!.recipe).toMatchObject({ length: 125 });
  });

  it("converts into a spec kept in inches, exactly", () => {
    const inch = parseDesignSpecification({
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Inch",
      units: "in",
      components: [{ id: "part", type: "box", parameters: { length: 4, width: 2, height: 1 } }],
    });
    if (!inch.ok) throw new Error("bad");
    const next = applyParameterEdits(inch.spec, [{ key: "length", value: 127, unit: "mm" }]);
    expect(next.components[0]!.parameters.length).toBe(5);
  });

  it("does not mutate the input and rejects unknown keys", () => {
    const before = JSON.stringify(plate);
    applyParameterEdits(plate, [{ key: "length", value: 1 }]);
    expect(JSON.stringify(plate)).toBe(before);
    expect(() => applyParameterEdits(plate, [{ key: "colour", value: 1 }])).toThrow(/unknown/);
  });
});

describe("componentMaterial", () => {
  it("returns the component's material, or nothing when unstated", () => {
    const withMat = spec(
      { id: "part", type: "box", materialId: "al", parameters: { length: 1, width: 1, height: 1 } },
      { materials: [{ id: "al", name: "Aluminum", source: "user" }] },
    );
    expect(componentMaterial(withMat)).toEqual({ name: "Aluminum" });
    expect(componentMaterial(plate)).toBeUndefined();
  });
});

describe("change impact (Phase 4)", () => {
  it("follows mounting and connection relationships transitively", () => {
    const spec = {
      components: [
        { id: "frame" },
        { id: "roller" },
        { id: "belt" },
        { id: "motor" },
        { id: "label" },
      ],
      relationships: [
        { type: "mountedOn", source: "roller", target: "frame" },
        { type: "connectsTo", source: "belt", target: "roller" },
        { type: "mountedOn", source: "motor", target: "frame" },
      ],
    };
    const r = changeImpact(spec, ["frame"]);
    expect(r.map((x) => x.id).sort()).toEqual(["belt", "motor", "roller"]);
    expect(r.find((x) => x.id === "belt")!.via).toEqual(["frame", "roller", "belt"]);
    expect(changeImpact(spec, ["label"])).toEqual([]);
  });
});

describe("canvas component edits (Phase 8)", () => {
  const asm = spec(
    { id: "base", type: "plate", parameters: { length: 100, width: 60, thickness: 5 } },
    {},
  );
  it("edits a parameter with unit conversion, a quantity and a placement", () => {
    const s = applyComponentEdits(asm, [
      { componentId: "base", op: "param", key: "length", value: 12, unit: "cm" },
      { componentId: "base", op: "quantity", quantity: 4 },
      {
        componentId: "base",
        op: "placement",
        position: [1, 2, 0],
        unit: "cm",
        rotation: { axis: "Z", angleDeg: 90 },
      },
    ]);
    const c = s.components[0]!;
    expect(c.parameters.length).toBe(120);
    expect(c.quantity).toBe(4);
    expect(c.placement).toEqual({ position: [10, 20, 0], rotation: { axis: "Z", angleDeg: 90 } });
    expect(asm.components[0]!.parameters.length).toBe(100);
    expect(describeComponentEdits([{ componentId: "base", op: "quantity", quantity: 4 }])).toBe(
      "base quantity=4",
    );
  });
  it("refuses bad values and unknown components", () => {
    const bad = [
      { componentId: "nope", op: "quantity", quantity: 1 },
      { componentId: "base", op: "quantity", quantity: 1.5 },
      { componentId: "base", op: "quantity", quantity: 0 },
      { componentId: "base", op: "param", key: "length", value: -1 },
      { componentId: "base", op: "param", key: "colour", value: 1 },
      { componentId: "base", op: "placement", position: [Number.NaN, 0, 0] },
    ] as const;
    for (const e of bad) expect(() => applyComponentEdits(asm, [e as never])).toThrow();
  });
});
