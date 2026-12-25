import {
  validateMeasurements,
  type ExpectedGeometry,
  type Finding,
  type MeasuredBody,
  type MeasuredCylinder,
  type Tolerances,
} from "./measurements.js";

/**
 * Whole-design validation (§13): everything deterministic that can be checked about one
 * engine-built revision. Inputs are engine measurements, engine state and file bytes,
 * never model (LLM) output. The LLM may explain findings later; it never decides them.
 */

export type DesignValidationStatus =
  "geometry_validated" | "validation_failed" | "requires_engineering_review";

/** Structural copy of the spec's constraint union (this package has no dependencies). */
export type DesignConstraint =
  | { type: "minimumThickness"; value: number; parameter?: string }
  | { type: "maximumThickness"; value: number; parameter?: string }
  | { type: "minimumDimension"; parameter: string; value: number }
  | { type: "maximumDimension"; parameter: string; value: number }
  | { type: "boundingBox"; maxLength: number; maxWidth: number; maxHeight: number }
  | { type: "clearance"; between: [string, string]; minimum: number };

export interface EngineParameter {
  name: string;
  value: number;
  unit: string;
  error: string | null;
}

export interface ExportCheck {
  kind: string;
  /** File bytes (only the head and tail are inspected). */
  head: Uint8Array;
  tail: Uint8Array;
  bytes: number;
}

export interface DrawingCheckFinding {
  kind: string;
  why: string;
}

export interface DesignValidationInput {
  expected: ExpectedGeometry;
  bodies: MeasuredBody[];
  cylinders?: MeasuredCylinder[] | undefined;
  tolerances?: Tolerances;
  /** Flat parameter values of the specification, in mm (counts as numbers). */
  specParameters: Record<string, number>;
  /** Engine parameters the translator created: engine name → expected mm value. */
  expectedEngineParameters: { name: string; key: string; valueMm: number }[];
  /** `inspect_design` params and document unit, as the engine reports them. */
  engineParameters: EngineParameter[];
  engineUnits: string;
  /** Timeline features with an error (invalid topology / failed features). */
  failedFeatures: { name: string; error: string }[];
  constraints: DesignConstraint[];
  /** Spec unit system and whether every length converted cleanly. */
  exports: ExportCheck[];
  drawing?: DrawingCheckFinding[] | undefined;
  /** Material state: assigned engine material, unknown material, or none. */
  material:
    | { state: "assigned"; name: string; massG: number }
    | { state: "unknown"; name: string }
    | { state: "none" };
}

export interface DesignValidationReport {
  status: DesignValidationStatus;
  findings: Finding[];
}

const THICKNESS_KEYS = ["wallThickness", "thickness"];

export function validateDesign(input: DesignValidationInput): DesignValidationReport {
  const lenTol = input.tolerances?.lengthMm ?? 0.001;
  const findings: Finding[] = [];

  // 1. Invalid geometry / topology: features that failed to build.
  findings.push(
    input.failedFeatures.length
      ? {
          check: "featureErrors",
          severity: "error",
          message: `features failed in the engine: ${input.failedFeatures.map((f) => `${f.name} (${f.error})`).join("; ")}`,
          actual: input.failedFeatures.length,
        }
      : {
          check: "featureErrors",
          severity: "info",
          message: "every feature rebuilt without error",
        },
  );

  // 2. Requested vs actual dimensions, closed solids, body count, holes (Phase 1 checks).
  findings.push(
    ...validateMeasurements(input.expected, input.bodies, input.tolerances ?? {}, input.cylinders)
      .findings,
  );

  // 3. Unit mismatches: the engine document unit and every parameter the translator set
  //    must read back as the same millimetre value (catches unit conversion slips).
  if (input.engineUnits !== "mm") {
    findings.push({
      check: "units",
      severity: "error",
      message: `the engine document is in ${input.engineUnits}, expected mm`,
    });
  }
  const mismatched: string[] = [];
  for (const p of input.expectedEngineParameters) {
    const e = input.engineParameters.find((x) => x.name === p.name);
    if (!e) mismatched.push(`${p.key}: missing in the engine`);
    else if (e.error) mismatched.push(`${p.key}: ${e.error}`);
    else if (e.unit !== "mm") mismatched.push(`${p.key}: engine unit ${e.unit}`);
    else if (Math.abs(e.value - p.valueMm) > lenTol)
      mismatched.push(`${p.key}: engine ${e.value} mm, specification ${p.valueMm} mm`);
  }
  findings.push(
    mismatched.length
      ? {
          check: "units",
          severity: "error",
          message: `engine parameters do not match the specification: ${mismatched.join("; ")}`,
          actual: mismatched.length,
        }
      : {
          check: "units",
          severity: "info",
          message: `${input.expectedEngineParameters.length} engine parameters read back in mm with the specified values`,
        },
  );

  // 4. Missing required objects: every expected parameter exists (above) and a body exists.
  if (input.bodies.length === 0) {
    findings.push({
      check: "requiredObjects",
      severity: "error",
      message: "the engine reports no solid body",
    });
  }

  // 5. Constraints (broken constraints, design boundary).
  const size = sizeOf(input.bodies);
  for (const c of input.constraints) findings.push(checkConstraint(c, input.specParameters, size));

  // 6. Intersecting components / unexpected gaps: one-part designs have no second body.
  findings.push({
    check: "componentInterference",
    severity: "info",
    message:
      input.bodies.length <= 1
        ? "single-part design: no component pairs to intersect or leave gaps (assemblies arrive in Phase 4)"
        : `${input.bodies.length} bodies present; pairwise interference checks arrive with assemblies in Phase 4`,
  });

  // 7. Export failures: every file must be non-empty and carry its format's signature.
  for (const x of input.exports) findings.push(checkExport(x));

  // 8. The engine's own drawing check (lost dimensions are real errors in the sheet).
  if (input.drawing) {
    const lost = input.drawing.filter((d) => d.kind === "lost" || d.kind === "dangling");
    const other = input.drawing.filter(
      (d) => !["lost", "dangling", "empty_field"].includes(d.kind),
    );
    findings.push(
      lost.length
        ? {
            check: "drawing",
            severity: "error",
            message: `the drawing lost references: ${lost.map((d) => d.why).join("; ")}`,
          }
        : other.length
          ? {
              check: "drawing",
              severity: "warning",
              message: `drawing check: ${other.map((d) => `${d.kind}: ${d.why}`).join("; ")}`,
            }
          : {
              check: "drawing",
              severity: "info",
              message: "the engine's drawing check found no broken dimension or view",
            },
    );
  }

  // 9. Material and mass.
  const m = input.material;
  findings.push(
    m.state === "assigned"
      ? {
          check: "material",
          severity: "info",
          message: `${m.name} assigned in the engine; mass ${round(m.massG)} g computed from its density`,
          actual: round(m.massG),
        }
      : m.state === "unknown"
        ? {
            check: "material",
            severity: "warning",
            message: `material "${m.name}" is not in the engine's material library, so mass was not computed`,
          }
        : {
            check: "material",
            severity: "info",
            message: "no material specified; mass is not computed",
          },
  );

  const status: DesignValidationStatus = findings.some((f) => f.severity === "error")
    ? "validation_failed"
    : findings.some((f) => f.severity === "warning")
      ? "requires_engineering_review"
      : "geometry_validated";
  return { status, findings };
}

function sizeOf(bodies: MeasuredBody[]): [number, number, number] | null {
  if (!bodies.length) return null;
  return [0, 1, 2].map(
    (i) =>
      Math.max(...bodies.map((b) => b.bbox.max[i]!)) -
      Math.min(...bodies.map((b) => b.bbox.min[i]!)),
  ) as [number, number, number];
}

function checkConstraint(
  c: DesignConstraint,
  params: Record<string, number>,
  size: [number, number, number] | null,
): Finding {
  const check = `constraint.${c.type}`;
  switch (c.type) {
    case "minimumThickness":
    case "maximumThickness": {
      const keys = c.parameter ? [c.parameter] : THICKNESS_KEYS.filter((k) => k in params);
      if (!keys.length) {
        return {
          check,
          severity: "warning",
          message: `no thickness parameter to check a ${c.type} of ${c.value} mm against; needs engineering review`,
        };
      }
      const bad = keys.filter((k) =>
        c.type === "minimumThickness" ? params[k]! < c.value : params[k]! > c.value,
      );
      return bad.length
        ? {
            check,
            severity: "error",
            message: `${bad.map((k) => `${k} ${params[k]} mm`).join(", ")} breaks the ${c.type} of ${c.value} mm`,
            expected: c.value,
            actual: params[bad[0]!]!,
          }
        : {
            check,
            severity: "info",
            message: `${keys.join(", ")} satisfies the ${c.type} of ${c.value} mm`,
          };
    }
    case "minimumDimension":
    case "maximumDimension": {
      const v = params[c.parameter];
      if (v === undefined) {
        return {
          check,
          severity: "error",
          message: `constraint names "${c.parameter}", which the design does not have`,
        };
      }
      const ok = c.type === "minimumDimension" ? v >= c.value : v <= c.value;
      return {
        check,
        severity: ok ? "info" : "error",
        message: `${c.parameter} is ${v} mm; the ${c.type === "minimumDimension" ? "minimum" : "maximum"} is ${c.value} mm`,
        expected: c.value,
        actual: v,
      };
    }
    case "boundingBox": {
      if (!size)
        return { check, severity: "error", message: "no body to fit in the design boundary" };
      const limits = [c.maxLength, c.maxWidth, c.maxHeight];
      const over = size
        .map((s, i) => (s > limits[i]! + 1e-9 ? `${"XYZ"[i]} ${round(s)} > ${limits[i]} mm` : null))
        .filter(Boolean);
      return {
        check: "designBoundary",
        severity: over.length ? "error" : "info",
        message: over.length
          ? `the part leaves the design boundary: ${over.join(", ")}`
          : `the measured part (${size.map(round).join(" × ")} mm) fits the ${limits.join(" × ")} mm boundary`,
        expected: limits,
        actual: size.map(round),
      };
    }
    case "clearance":
      return {
        check,
        severity: "warning",
        message: `clearance between ${c.between.join(" and ")} cannot be measured on a single-part design; needs engineering review`,
      };
  }
}

const ascii = (b: Uint8Array) => String.fromCharCode(...b);

export function checkExport(x: ExportCheck): Finding {
  const check = `export.${x.kind}`;
  const head = ascii(x.head);
  const tail = ascii(x.tail);
  let ok = x.bytes > 0;
  let why: string;
  switch (x.kind) {
    case "glb":
      ok &&= head.startsWith("glTF");
      why = "GLB magic 'glTF'";
      break;
    case "step":
      ok &&= head.startsWith("ISO-10303-21") && /END-ISO-10303-21;\s*$/.test(tail);
      why = "STEP header and END-ISO-10303-21";
      break;
    case "stl": {
      const dv = new DataView(x.head.buffer, x.head.byteOffset, x.head.byteLength);
      const triangles = x.head.byteLength >= 84 ? dv.getUint32(80, true) : -1;
      const binaryOk = triangles > 0 && x.bytes === 84 + 50 * triangles;
      const asciiOk = head.startsWith("solid") && /endsolid/.test(tail);
      ok &&= binaryOk || asciiOk;
      why = binaryOk ? `binary STL, ${triangles} triangles` : "STL structure";
      break;
    }
    case "iges": {
      // IGES: 80-column records; the first is a Start (S) record, the last the Terminate (T) one.
      const first = head.split(/\r?\n/)[0] ?? "";
      ok &&=
        first.length >= 73 &&
        first[72] === "S" &&
        /T\s+1\s*$/.test(tail.trimEnd().split(/\r?\n/).pop() ?? "");
      why = "IGES Start and Terminate records";
      break;
    }
    case "obj":
      ok &&= /(^|\n)v\s+-?\d/.test(head) && /(^|\n)f\s+\d/.test(head + tail);
      why = "OBJ vertex and face records";
      break;
    case "3mf":
      ok &&= x.head[0] === 0x50 && x.head[1] === 0x4b && x.head[2] === 0x03 && x.head[3] === 0x04;
      why = "3MF (ZIP container)";
      break;
    case "native":
      ok &&= x.bytes > 64;
      why = "non-empty native design file";
      break;
    case "drawing_pdf":
      ok &&= head.startsWith("%PDF-") && /%%EOF\s*$/.test(tail);
      why = "PDF header and %%EOF";
      break;
    case "drawing_svg":
    case "drawing_svg_blueprint":
      ok &&= /<svg[\s>]/.test(head) && /<\/svg>\s*$/.test(tail);
      why = "SVG root element";
      break;
    case "drawing_dxf":
      ok &&= /SECTION/.test(head) && /EOF\s*$/.test(tail);
      why = "DXF SECTION … EOF";
      break;
    default:
      ok = false;
      why = "unknown format";
  }
  return {
    check,
    severity: ok ? "info" : "error",
    message: ok
      ? `${x.kind} file verified (${why}, ${x.bytes} bytes)`
      : `${x.kind} export is broken or empty (expected ${why})`,
    actual: x.bytes,
  };
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}
