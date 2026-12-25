import { describe, expect, it } from "vitest";
import { parseDesignSpecification, resolveMechanicalComponents } from "@formgrid/design-schema";
import { LIBRARY, libraryComponent } from "../src/index.js";

describe("component library", () => {
  it("every entry resolves to a buildable recipe and cites its source", () => {
    for (const c of LIBRARY) {
      const { component, assumption } = libraryComponent(c.id, { componentId: "part" });
      const r = parseDesignSpecification({
        schemaVersion: "1.0",
        projectType: "mechanical",
        name: c.name,
        units: "mm",
        components: [component],
      });
      expect(r.ok, c.id).toBe(true);
      if (r.ok) expect(resolveMechanicalComponents(r.spec).ok, c.id).toBe(true);
      expect(assumption).toContain(c.source);
    }
  });

  it("assembles library parts with placements and overrides", () => {
    const plate = libraryComponent("mount-plate-m3", { componentId: "plate" });
    const rollers = libraryComponent("roller-30-200", {
      componentId: "roller",
      quantity: 3,
      overrides: { height: 150 },
      placement: { position: [0, 75, 40], rotation: { axis: "X", angleDeg: 90 } },
    });
    const r = parseDesignSpecification({
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Rig",
      units: "mm",
      components: [plate.component, rollers.component],
      assumptions: [plate.assumption, rollers.assumption].map((text, i) => ({
        id: `a${i + 1}`,
        text,
        source: "system",
      })),
    });
    expect(r.ok, JSON.stringify(r.ok ? "" : r.issues)).toBe(true);
    if (!r.ok) return;
    const res = resolveMechanicalComponents(r.spec);
    expect(res.ok).toBe(true);
    expect(r.spec.components[1]!.parameters.height).toBe(150);
    expect(() => libraryComponent("nope", { componentId: "x" })).toThrow();
  });
});
