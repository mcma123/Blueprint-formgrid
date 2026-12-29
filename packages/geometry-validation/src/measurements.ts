/**
 * @formgrid/geometry-validation: deterministic checks on engine MEASUREMENTS (§13).
 *
 * Inputs are numbers the geometry engine measured, never LLM output. Phase 1 covers
 * requested-vs-actual dimensions, closed solids and body count; Phase 2 adds the rest of §13.
 */

export type Severity = "error" | "warning" | "info";

export interface Finding {
  check: string;
  severity: Severity;
  message: string;
  expected?: number | number[];
  actual?: number | number[];
}

export type ValidationStatus = "geometry_validated" | "validation_failed";

export interface ValidationReport {
  status: ValidationStatus;
  findings: Finding[];
}

export interface MeasuredBody {
  name: string;
  closed: boolean;
  volume_mm3: number;
  bbox: { min: [number, number, number]; max: [number, number, number] };
}

export interface ExpectedGeometry {
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  volumeMm3: number;
  bodyCount: number;
  holes?: { x: number; y: number; diameter: number }[];
  /**
   * Free-form parts (Phase 9): bboxMin/bboxMax is the envelope of the added material (the part
   * must lie within it) and there is no analytic volume (it must be positive).
   */
  freeForm?: boolean;
}

/** A cylindrical face the engine reports (body_topology, faces: "cylinders"). */
export interface MeasuredCylinder {
  axis: [number, number, number];
  origin: [number, number, number];
  radius: number;
}

export interface Tolerances {
  /** Absolute length tolerance. Default 0.001 mm. */
  lengthMm?: number;
  /** Relative volume tolerance. Default 1e-6. */
  volumeRelative?: number;
}

const AXES = ["X", "Y", "Z"] as const;

export function validateMeasurements(
  expected: ExpectedGeometry,
  bodies: MeasuredBody[],
  tol: Tolerances = {},
  cylinders?: MeasuredCylinder[],
): ValidationReport {
  const lenTol = tol.lengthMm ?? 0.001;
  const volTol = tol.volumeRelative ?? 1e-6;
  const findings: Finding[] = [];

  if (bodies.length !== expected.bodyCount) {
    findings.push({
      check: "bodyCount",
      severity: "error",
      message: `expected ${expected.bodyCount} solid body, the engine reports ${bodies.length}`,
      expected: expected.bodyCount,
      actual: bodies.length,
    });
  }

  for (const b of bodies) {
    if (!b.closed) {
      findings.push({
        check: "closedSolid",
        severity: "error",
        message: `body "${b.name}" is not a closed solid`,
      });
    }
  }

  if (bodies.length > 0) {
    const min = [0, 1, 2].map((i) => Math.min(...bodies.map((b) => b.bbox.min[i]!)));
    const max = [0, 1, 2].map((i) => Math.max(...bodies.map((b) => b.bbox.max[i]!)));
    if (expected.freeForm) {
      AXES.forEach((axis, i) => {
        const ok =
          min[i]! >= expected.bboxMin[i]! - lenTol - 1e-6 * Math.abs(expected.bboxMin[i]!) &&
          max[i]! <= expected.bboxMax[i]! + lenTol + 1e-6 * Math.abs(expected.bboxMax[i]!);
        findings.push({
          check: `dimension${axis}`,
          severity: ok ? "info" : "error",
          message: ok
            ? `${axis} extent ${round(min[i]!)}…${round(max[i]!)} mm lies within the authored shape`
            : `${axis} extent ${round(min[i]!)}…${round(max[i]!)} mm goes outside the authored shape (${round(expected.bboxMin[i]!)}…${round(expected.bboxMax[i]!)} mm)`,
          expected: [round(expected.bboxMin[i]!), round(expected.bboxMax[i]!)],
          actual: [round(min[i]!), round(max[i]!)],
        });
      });
      const volume = bodies.reduce((s, b) => s + b.volume_mm3, 0);
      findings.push({
        check: "volume",
        severity: volume > 0 ? "info" : "error",
        message:
          volume > 0
            ? `volume ${round(volume)} mm³ measured by the engine (free-form: no analytic value to compare)`
            : "the part has no volume",
        actual: round(volume),
      });
    } else {
      AXES.forEach((axis, i) => {
        const expSize = expected.bboxMax[i]! - expected.bboxMin[i]!;
        const actSize = max[i]! - min[i]!;
        const ok =
          Math.abs(expSize - actSize) <= lenTol &&
          Math.abs(expected.bboxMin[i]! - min[i]!) <= lenTol;
        findings.push({
          check: `dimension${axis}`,
          severity: ok ? "info" : "error",
          message: ok
            ? `${axis} size ${round(actSize)} mm matches the specification`
            : `${axis} size is ${round(actSize)} mm (from ${round(min[i]!)}), the specification asks for ${round(expSize)} mm (from ${round(expected.bboxMin[i]!)})`,
          expected: round(expSize),
          actual: round(actSize),
        });
      });

      const volume = bodies.reduce((s, b) => s + b.volume_mm3, 0);
      const rel = Math.abs(volume - expected.volumeMm3) / Math.max(expected.volumeMm3, 1e-9);
      findings.push({
        check: "volume",
        severity: rel <= volTol ? "info" : "error",
        message:
          rel <= volTol
            ? `volume ${round(volume)} mm³ matches the analytic value`
            : `volume is ${round(volume)} mm³, the analytic value is ${round(expected.volumeMm3)} mm³ (${(rel * 100).toFixed(4)} % off)`,
        expected: round(expected.volumeMm3),
        actual: round(volume),
      });
    }
  }

  if (expected.holes?.length) {
    const vertical = (cylinders ?? []).filter((c) => Math.abs(Math.abs(c.axis[2]) - 1) < 1e-9);
    const missing = expected.holes.filter(
      (h) =>
        !vertical.some(
          (c) =>
            Math.abs(c.origin[0] - h.x) <= lenTol &&
            Math.abs(c.origin[1] - h.y) <= lenTol &&
            Math.abs(c.radius * 2 - h.diameter) <= lenTol,
        ),
    );
    findings.push({
      check: "holePositions",
      severity: missing.length ? "error" : "info",
      message: missing.length
        ? `${missing.length} of ${expected.holes.length} holes are not where the specification puts them: ${missing.map((h) => `Ø${h.diameter} at (${round(h.x)}, ${round(h.y)})`).join(", ")}`
        : `${expected.holes.length} holes measured at the specified centres and diameter`,
      expected: expected.holes.length,
      actual: expected.holes.length - missing.length,
    });
  }

  const failed = findings.some((f) => f.severity === "error");
  return { status: failed ? "validation_failed" : "geometry_validated", findings };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
