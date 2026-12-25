import { checkExport, type DesignValidationReport, type ExportCheck } from "./design.js";
import type { Finding, MeasuredBody } from "./measurements.js";

/**
 * Assembly validation (§13, Phase 4): each part is measured by the engine where it was placed
 * (its own body: closed, volume, bounding box), and the engine's interference check proves no two
 * parts overlap. Expected values come from the parts' recipes and placements, never from a model.
 */

export interface AssemblyPartExpectation {
  id: string;
  name: string;
  bodyName: string;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  volumeMm3: number;
}

export interface EngineInterference {
  a: string;
  b: string;
  volume_mm3: number;
  intent?: string | undefined;
}

export interface AssemblyValidationInput {
  parts: AssemblyPartExpectation[];
  bodies: MeasuredBody[];
  interferences: EngineInterference[];
  pairsChecked: number;
  interferenceComplete: boolean;
  failedFeatures: { name: string; error: string }[];
  exports: ExportCheck[];
  materials: { part: string; state: "assigned" | "unknown" | "none"; name?: string | undefined }[];
  toleranceMm?: number;
}

const f3 = (v: number[]) => v.map((x) => +x.toFixed(3)).join(", ");

export function validateAssembly(input: AssemblyValidationInput): DesignValidationReport {
  const tol = input.toleranceMm ?? 0.001;
  const findings: Finding[] = [];
  findings.push(
    input.failedFeatures.length
      ? {
          check: "featureErrors",
          severity: "error",
          message: input.failedFeatures.map((f) => `${f.name}: ${f.error}`).join("; "),
        }
      : {
          check: "featureErrors",
          severity: "info",
          message: "every feature of every part rebuilt without error",
        },
  );
  findings.push(
    input.bodies.length === input.parts.length
      ? {
          check: "bodyCount",
          severity: "info",
          message: `${input.parts.length} parts, one body each`,
        }
      : {
          check: "bodyCount",
          severity: "error",
          message: `${input.bodies.length} bodies for ${input.parts.length} parts`,
          expected: input.parts.length,
          actual: input.bodies.length,
        },
  );
  for (const p of input.parts) {
    const b = input.bodies.find((x) => x.name === p.bodyName);
    if (!b) {
      findings.push({
        check: `part.${p.id}`,
        severity: "error",
        message: `${p.name}: no body "${p.bodyName}" in the model`,
      });
      continue;
    }
    const volTol = Math.max(tol, p.volumeMm3 * 1e-6);
    const bboxOk = [0, 1, 2].every(
      (i) =>
        Math.abs(b.bbox.min[i]! - p.bboxMin[i]!) <= tol &&
        Math.abs(b.bbox.max[i]! - p.bboxMax[i]!) <= tol,
    );
    const ok = b.closed && Math.abs(b.volume_mm3 - p.volumeMm3) <= volTol && bboxOk;
    findings.push({
      check: `part.${p.id}`,
      severity: ok ? "info" : "error",
      message: ok
        ? `${p.name}: closed solid, ${b.volume_mm3.toFixed(3)} mm³, placed at [${f3(b.bbox.min)}]…[${f3(b.bbox.max)}] mm as specified`
        : `${p.name}: measured ${b.closed ? "closed" : "OPEN"} ${b.volume_mm3.toFixed(3)} mm³ at [${f3(b.bbox.min)}]…[${f3(b.bbox.max)}] mm; expected ${p.volumeMm3.toFixed(3)} mm³ at [${f3(p.bboxMin)}]…[${f3(p.bboxMax)}] mm`,
      expected: [...p.bboxMin, ...p.bboxMax],
      actual: [...b.bbox.min, ...b.bbox.max],
    });
  }
  const clashes = input.interferences.filter((x) => x.intent !== "intended" && x.volume_mm3 > tol);
  findings.push(
    clashes.length
      ? {
          check: "componentInterference",
          severity: "error",
          message: clashes
            .map((x) => `${x.a} and ${x.b} overlap by ${x.volume_mm3.toFixed(3)} mm³`)
            .join("; "),
        }
      : input.interferenceComplete
        ? {
            check: "componentInterference",
            severity: "info",
            message: `no two parts overlap (engine interference check, ${input.pairsChecked} body pair(s) checked; touching faces are allowed)`,
          }
        : {
            check: "componentInterference",
            severity: "warning",
            message: "the interference check did not finish within its time budget",
          },
  );
  for (const x of input.exports) findings.push(checkExport(x));
  for (const m of input.materials) {
    if (m.state === "unknown")
      findings.push({
        check: `material.${m.part}`,
        severity: "warning",
        message: `${m.part}: "${m.name}" is not in the engine's material library, so no mass`,
      });
  }
  const status = findings.some((f) => f.severity === "error")
    ? "validation_failed"
    : findings.some((f) => f.severity === "warning")
      ? "requires_engineering_review"
      : "geometry_validated";
  return { status, findings };
}

/** A part's local box after a quarter-turn about a principal axis, then a translation (mm). */
export function placeBox(
  min: [number, number, number],
  max: [number, number, number],
  placement?: {
    position: [number, number, number];
    rotation?: { axis: "X" | "Y" | "Z"; angleDeg: number } | undefined;
  },
): { min: [number, number, number]; max: [number, number, number] } {
  const t = placement?.position ?? [0, 0, 0];
  const rot = placement?.rotation;
  const k = rot ? (((rot.angleDeg / 90) % 4) + 4) % 4 : 0;
  const c = [1, 0, -1, 0][k]!;
  const s = [0, 1, 0, -1][k]!;
  const turn = (p: number[]): number[] => {
    const [x, y, z] = p as [number, number, number];
    if (!rot || k === 0) return [x, y, z];
    if (rot.axis === "X") return [x, y * c - z * s, y * s + z * c];
    if (rot.axis === "Y") return [x * c + z * s, y, -x * s + z * c];
    return [x * c - y * s, x * s + y * c, z];
  };
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) =>
    turn([i & 1 ? max[0] : min[0], i & 2 ? max[1] : min[1], i & 4 ? max[2] : min[2]]),
  );
  const lo = [0, 1, 2].map((i) => Math.min(...corners.map((p) => p[i]!)) + t[i]!) as [
    number,
    number,
    number,
  ];
  const hi = [0, 1, 2].map((i) => Math.max(...corners.map((p) => p[i]!)) + t[i]!) as [
    number,
    number,
    number,
  ];
  return { min: lo, max: hi };
}

/**
 * Imported geometry (Phase 4, 4.9.1): there is no specification, so nothing can be "validated"
 * against intent. Checks what can be checked (bodies exist, closed solids, positive volume,
 * exports verified) and caps the result at "requires engineering review".
 */
export function validateImport(input: {
  format: string;
  bodies: MeasuredBody[];
  exports: ExportCheck[];
}): DesignValidationReport {
  const findings: Finding[] = [];
  const open = input.bodies.filter((b) => !b.closed);
  findings.push({
    check: "importedGeometry",
    severity: "warning",
    message: `imported from .${input.format}: ${input.bodies.length} bod${input.bodies.length === 1 ? "y" : "ies"} measured by the engine; there is no specification to compare them with, so an engineer must review the design intent`,
  });
  findings.push(
    open.length
      ? {
          check: "closedSolid",
          severity: input.format === "stl" || input.format === "obj" ? "warning" : "error",
          message: `not closed solids: ${open.map((b) => b.name).join(", ")}`,
        }
      : {
          check: "closedSolid",
          severity: "info",
          message: "every imported body is a closed solid",
        },
  );
  const empty = input.bodies.filter((b) => !(b.volume_mm3 > 0));
  if (empty.length)
    findings.push({
      check: "volume",
      severity: "error",
      message: `no volume: ${empty.map((b) => b.name).join(", ")}`,
    });
  for (const x of input.exports) findings.push(checkExport(x));
  const status = findings.some((f) => f.severity === "error")
    ? "validation_failed"
    : "requires_engineering_review";
  return { status, findings };
}
