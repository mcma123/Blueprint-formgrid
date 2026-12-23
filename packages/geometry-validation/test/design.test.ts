import { describe, expect, it } from "vitest";
import { validateDesign, type DesignValidationInput } from "../src/index.js";

const enc = (s: string) => new TextEncoder().encode(s);

function stl(triangles: number): { head: Uint8Array; bytes: number } {
  const head = new Uint8Array(84);
  new DataView(head.buffer).setUint32(80, triangles, true);
  return { head, bytes: 84 + 50 * triangles };
}

function base(over: Partial<DesignValidationInput> = {}): DesignValidationInput {
  const s = stl(12);
  return {
    expected: { bboxMin: [0, 0, 0], bboxMax: [100, 60, 5], volumeMm3: 30000, bodyCount: 1 },
    bodies: [
      {
        name: "Plate",
        closed: true,
        volume_mm3: 30000,
        bbox: { min: [0, 0, 0], max: [100, 60, 5] },
      },
    ],
    specParameters: { length: 100, width: 60, thickness: 5 },
    expectedEngineParameters: [
      { name: "part_length", key: "length", valueMm: 100 },
      { name: "part_thickness", key: "thickness", valueMm: 5 },
    ],
    engineParameters: [
      { name: "part_length", value: 100, unit: "mm", error: null },
      { name: "part_thickness", value: 5, unit: "mm", error: null },
    ],
    engineUnits: "mm",
    failedFeatures: [],
    constraints: [],
    exports: [
      { kind: "glb", head: enc("glTF\u0002\u0000"), tail: enc("x"), bytes: 900 },
      {
        kind: "step",
        head: enc("ISO-10303-21;\nHEADER;"),
        tail: enc("ENDSEC;\nEND-ISO-10303-21;\n"),
        bytes: 4000,
      },
      { kind: "stl", head: s.head, tail: enc(""), bytes: s.bytes },
      { kind: "drawing_pdf", head: enc("%PDF-1.7"), tail: enc("trailer\n%%EOF\n"), bytes: 6000 },
      {
        kind: "drawing_svg",
        head: enc('<?xml version="1.0"?>\n<svg xmlns="x">'),
        tail: enc("</svg>\n"),
        bytes: 5000,
      },
      {
        kind: "drawing_dxf",
        head: enc("  0\nSECTION\n  2\nHEADER"),
        tail: enc("  0\nEOF\n"),
        bytes: 7000,
      },
    ],
    drawing: [{ kind: "empty_field", why: "component.finish has no value" }],
    material: { state: "assigned", name: "Aluminum", massG: 81 },
    ...over,
  };
}

const find = (r: ReturnType<typeof validateDesign>, check: string) =>
  r.findings.filter((f) => f.check === check);

describe("validateDesign", () => {
  it("validates a correct part, with every export verified", () => {
    const r = validateDesign(base());
    expect(r.status).toBe("geometry_validated");
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.findings.filter((f) => f.check.startsWith("export.")).length).toBe(6);
  });

  it("fails on a broken export file (export failures)", () => {
    const r = validateDesign(
      base({ exports: [{ kind: "drawing_pdf", head: enc("<html>"), tail: enc(""), bytes: 10 }] }),
    );
    expect(r.status).toBe("validation_failed");
    expect(find(r, "export.drawing_pdf")[0]!.severity).toBe("error");
    const s = stl(12);
    const truncated = validateDesign(
      base({ exports: [{ kind: "stl", head: s.head, tail: enc(""), bytes: s.bytes - 50 }] }),
    );
    expect(truncated.status).toBe("validation_failed");
  });

  it("fails on a unit mismatch between specification and engine", () => {
    const r = validateDesign(
      base({
        engineParameters: [
          { name: "part_length", value: 3.937, unit: "in", error: null },
          { name: "part_thickness", value: 5, unit: "mm", error: null },
        ],
      }),
    );
    expect(find(r, "units")[0]!.severity).toBe("error");
    expect(validateDesign(base({ engineUnits: "in" })).status).toBe("validation_failed");
  });

  it("fails when a required object is missing or a feature errored (invalid topology)", () => {
    expect(validateDesign(base({ engineParameters: [] })).status).toBe("validation_failed");
    expect(
      validateDesign(base({ failedFeatures: [{ name: "Hole2", error: "no body to cut" }] })).status,
    ).toBe("validation_failed");
    const none = validateDesign(base({ bodies: [] }));
    expect(find(none, "requiredObjects")[0]!.severity).toBe("error");
  });

  it("checks constraints: thickness, dimensions, boundary", () => {
    const thin = validateDesign(base({ constraints: [{ type: "minimumThickness", value: 6 }] }));
    expect(thin.status).toBe("validation_failed");
    expect(find(thin, "constraint.minimumThickness")[0]!.message).toMatch(/thickness 5 mm/);
    const ok = validateDesign(
      base({
        constraints: [
          { type: "minimumThickness", value: 3 },
          { type: "maximumDimension", parameter: "length", value: 120 },
          { type: "boundingBox", maxLength: 110, maxWidth: 60, maxHeight: 10 },
        ],
      }),
    );
    expect(ok.status).toBe("geometry_validated");
    const out = validateDesign(
      base({ constraints: [{ type: "boundingBox", maxLength: 90, maxWidth: 60, maxHeight: 10 }] }),
    );
    expect(find(out, "designBoundary")[0]!.message).toMatch(
      /leaves the design boundary: X 100 > 90/,
    );
  });

  it("asks for engineering review when a check cannot be decided deterministically", () => {
    const r = validateDesign(
      base({ constraints: [{ type: "clearance", between: ["a", "b"], minimum: 1 }] }),
    );
    expect(r.status).toBe("requires_engineering_review");
    const m = validateDesign(base({ material: { state: "unknown", name: "Unobtainium" } }));
    expect(m.status).toBe("requires_engineering_review");
  });

  it("fails when the engine's drawing check reports lost dimensions", () => {
    const r = validateDesign(
      base({ drawing: [{ kind: "lost", why: "face F2 no longer exists" }] }),
    );
    expect(find(r, "drawing")[0]!.severity).toBe("error");
  });
});
