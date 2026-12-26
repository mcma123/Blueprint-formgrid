import { describe, expect, it } from "vitest";
import { parseDesignSpecification, resolveMechanicalComponents } from "../src/index.js";

function spec(components: unknown[], units = "mm", parameters: Record<string, unknown> = {}) {
  const r = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: "electronics_enclosure",
    name: "Test",
    units,
    parameters,
    components,
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

const piEnclosure = {
  id: "housing",
  type: "enclosure",
  parameters: {
    length: 100,
    width: 75,
    height: 35,
    wallThickness: 2.5,
    holeDiameter: 2.7,
    holeSpacingX: 58,
    holeSpacingY: 49,
    ventSlotCount: 6,
    ventSlotWidth: 3,
    ventSlotHeight: 12,
  },
};

describe("resolveMechanicalComponents", () => {
  it("resolves a Raspberry Pi style enclosure", () => {
    const r = resolveMechanicalComponents(spec([piEnclosure]));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const recipe = r.components[0]!.recipe;
    expect(recipe.type).toBe("enclosure");
    if (recipe.type !== "enclosure") return;
    expect(recipe.mountingHoles).toEqual({ diameter: 2.7, spacingX: 58, spacingY: 49 });
    expect(recipe.ventilation?.slotCount).toBe(6);
  });

  it("converts units to millimetres", () => {
    const r = resolveMechanicalComponents(
      spec([{ id: "b", type: "box", parameters: { length: 1, width: 2, height: 0.5 } }], "in"),
    );
    expect(r.ok && r.components[0]!.recipe).toEqual({
      type: "box",
      length: 25.4,
      width: 50.8,
      height: 12.7,
    });
  });

  it("falls back to spec-level parameters", () => {
    const r = resolveMechanicalComponents(
      spec([{ id: "c", type: "cylinder", parameters: { height: 20 } }], "mm", { diameter: 12 }),
    );
    expect(r.ok && r.components[0]!.recipe).toEqual({ type: "cylinder", diameter: 12, height: 20 });
  });

  it("reports a missing dimension by name", () => {
    const r = resolveMechanicalComponents(
      spec([{ id: "b", type: "box", parameters: { length: 1, width: 2 } }]),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]!.message).toContain('missing parameter "height"');
  });

  it("rejects walls that leave no interior", () => {
    const r = resolveMechanicalComponents(
      spec([
        {
          id: "e",
          type: "enclosure",
          parameters: { length: 10, width: 10, height: 10, wallThickness: 5 },
        },
      ]),
    );
    expect(r.ok).toBe(false);
  });

  it("rejects a hole pattern that does not fit the floor", () => {
    const bad = { ...piEnclosure, parameters: { ...piEnclosure.parameters, holeSpacingX: 99 } };
    const r = resolveMechanicalComponents(spec([bad]));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.some((i) => i.path.includes("mountingHoles"))).toBe(true);
  });

  it("requires a hole group to be complete", () => {
    const partial = {
      id: "p",
      type: "plate",
      parameters: { length: 50, width: 50, thickness: 3, holeDiameter: 3 },
    };
    const r = resolveMechanicalComponents(spec([partial]));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]!.message).toContain("holeSpacingX");
  });

  it("refuses unknown component types honestly", () => {
    const r = resolveMechanicalComponents(spec([{ id: "g", type: "gearbox", parameters: {} }]));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]!.message).toContain("cannot be built yet");
  });

  it("resolves an assembly with placements in mm, and refuses duplicate part names (Phase 4)", () => {
    const b = {
      id: "a",
      type: "box",
      name: "Base",
      parameters: { length: 100, width: 60, height: 10 },
    };
    const post = {
      id: "b",
      type: "cylinder",
      name: "Post",
      parameters: { diameter: 20, height: 50 },
      placement: {
        position: [5, 3, 1] as [number, number, number],
        rotation: { axis: "X" as const, angleDeg: 90 as const },
      },
    };
    const s = spec([b, post]);
    s.units = "cm";
    const r = resolveMechanicalComponents(s);
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    if (!r.ok) return;
    expect(r.components[1]!.placement).toEqual({
      position: [50, 30, 10],
      rotation: { axis: "X", angleDeg: 90 },
    });
    const dup = resolveMechanicalComponents(spec([b, { ...b, id: "c" }]));
    expect(dup.ok).toBe(false);
  });
});

describe("imported parts (Phase 4, 4.9.1)", () => {
  const src = {
    format: "dxf" as const,
    artifactId: "a1",
    storageKey: "projects/p/attachments/a1/x.dxf",
    fileName: "x.dxf",
  };
  const spec = (components: unknown[]) => ({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "Import",
    units: "mm",
    components,
  });
  const resolved = (components: unknown[]): { issues: { message: string }[] } => {
    const p = parseDesignSpecification(spec(components));
    if (!p.ok) return { issues: p.issues };
    const r = resolveMechanicalComponents(p.spec);
    return { issues: r.ok ? [] : r.issues };
  };
  it("accepts a DXF outline with a thickness, alone", () => {
    expect(
      resolved([{ id: "part", type: "imported", source: src, parameters: { thickness: 5 } }])
        .issues,
    ).toEqual([]);
  });
  it("refuses a DXF without thickness, an import inside an assembly, and a source on other parts", () => {
    expect(resolved([{ id: "part", type: "imported", source: src }]).issues.length).toBeGreaterThan(
      0,
    );
    expect(
      resolved([
        { id: "a", type: "imported", source: { ...src, format: "step" } },
        { id: "b", type: "box", parameters: { length: 1, width: 1, height: 1 } },
      ]).issues.length,
    ).toBeGreaterThan(0);
    expect(
      resolved([
        { id: "b", type: "box", source: src, parameters: { length: 1, width: 1, height: 1 } },
      ]).issues.length,
    ).toBeGreaterThan(0);
    expect(resolved([{ id: "c", type: "imported" }]).issues[0]!.message).toMatch(/source file/);
  });
});
