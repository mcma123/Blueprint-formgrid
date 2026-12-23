import { describe, expect, it } from "vitest";
import { validateMeasurements } from "../src/index.js";

const expected = { bboxMin: [0, 0, 0], bboxMax: [10, 5, 2], volumeMm3: 100, bodyCount: 1 } as const;
const body = (over: object = {}) => ({
  name: "Box",
  closed: true,
  volume_mm3: 100,
  bbox: { min: [0, 0, 0] as [number, number, number], max: [10, 5, 2] as [number, number, number] },
  ...over,
});

describe("validateMeasurements", () => {
  it("passes an exact box", () => {
    const r = validateMeasurements({ ...expected, bboxMin: [0, 0, 0], bboxMax: [10, 5, 2] }, [
      body(),
    ]);
    expect(r.status).toBe("geometry_validated");
    expect(r.findings.filter((f) => f.severity === "error")).toHaveLength(0);
  });

  it("fails a wrong dimension and names the axis", () => {
    const r = validateMeasurements({ ...expected, bboxMin: [0, 0, 0], bboxMax: [10, 5, 2] }, [
      body({ bbox: { min: [0, 0, 0], max: [10, 6, 2] }, volume_mm3: 120 }),
    ]);
    expect(r.status).toBe("validation_failed");
    expect(r.findings.find((f) => f.check === "dimensionY")?.severity).toBe("error");
  });

  it("fails open shells and missing bodies", () => {
    expect(
      validateMeasurements({ ...expected, bboxMin: [0, 0, 0], bboxMax: [10, 5, 2] }, [
        body({ closed: false }),
      ]).status,
    ).toBe("validation_failed");
    expect(
      validateMeasurements({ ...expected, bboxMin: [0, 0, 0], bboxMax: [10, 5, 2] }, []).status,
    ).toBe("validation_failed");
  });
});

describe("hole positions", () => {
  const exp = {
    bboxMin: [0, 0, 0] as [number, number, number],
    bboxMax: [10, 5, 2] as [number, number, number],
    volumeMm3: 100,
    bodyCount: 1,
    holes: [{ x: 2, y: 2, diameter: 1 }],
  };
  const b = [
    {
      name: "B",
      closed: true,
      volume_mm3: 100,
      bbox: {
        min: [0, 0, 0] as [number, number, number],
        max: [10, 5, 2] as [number, number, number],
      },
    },
  ];
  it("passes when a vertical cylinder sits at the centre", () => {
    const r = validateMeasurements(exp, b, {}, [
      { axis: [0, 0, 1], origin: [2, 2, -50], radius: 0.5 },
    ]);
    expect(r.findings.find((f) => f.check === "holePositions")?.severity).toBe("info");
  });
  it("fails when the hole is elsewhere or missing", () => {
    expect(
      validateMeasurements(exp, b, {}, [{ axis: [0, 0, 1], origin: [5, 2, 0], radius: 0.5 }])
        .status,
    ).toBe("validation_failed");
    expect(validateMeasurements(exp, b, {}, []).status).toBe("validation_failed");
  });
});
