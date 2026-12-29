import type { DesignValidationReport, ExportCheck } from "./design.js";
import type { Finding } from "./measurements.js";

/**
 * Building validation (§13, Phase 3): checks one IFC revision against its specification using
 * only what IfcOpenShell measured from the written IFC file (areas from IfcSpace geometry,
 * opening extents from the opening solids, schema conformance from ifcopenshell.validate) and
 * the exported bytes. Expected values come from the spec by independent rectangle arithmetic
 * (design-schema `expectedBuildingAreas`). Never LLM output.
 */

export interface BuildingExpectation {
  storeys: { name: string }[];
  rooms: { id: string; name: string; netM2: number }[];
  openings: {
    id: string;
    kind: "door" | "window";
    widthM: number;
    heightM: number;
    sillM: number;
  }[];
  /** Outer extent of everything built (walls, slab, roof incl. overhang), metres. */
  bbox: { min: [number, number, number]; max: [number, number, number] };
  /** Flights between storeys: they must run exactly from floor level to the floor above. */
  stairs?: { id: string; zMinM: number; zMaxM: number }[] | undefined;
  /**
   * Free-form buildings (schemaVersion 2.0): every authored element must be built with a
   * solid body, and the built extent must lie WITHIN `bbox` (cuts may remove material).
   */
  freeForm?: { elements: { id: string; name: string }[] } | undefined;
}

/** The parts of the worker's report these checks read (structural; no package dependency). */
export interface MeasuredBuilding {
  ifcSchema: string;
  lengthUnit: string;
  schemaIssues: string[];
  counts: Record<string, number>;
  storeys: { name: string }[];
  spaces: { specId: string | null; name: string; netAreaM2: number }[];
  overlaps: { a: string | null; b: string | null; areaM2: number }[];
  openings: {
    opening: string;
    host: string | null;
    hostedAlongWall: boolean;
    hostedVertically: boolean;
    widthM?: number | undefined;
    heightM?: number | undefined;
    fillings: { name: string; specId?: string | null | undefined; withinOpening: boolean }[];
  }[];
  materials: Record<string, string | null>;
  bboxMinM: number[];
  bboxMaxM: number[];
  elements?: { specId?: string | null | undefined; name: string; volumeM3: number }[] | undefined;
  stairs?:
    | { specId: string | null; zMinM: number; zMaxM: number; risers?: number | null | undefined }[]
    | undefined;
}

export interface BuildingValidationInput {
  expected: BuildingExpectation;
  measured: MeasuredBuilding;
  exports: ExportCheck[];
  /** Area tolerance: the larger of `areaM2` and `areaRelative` × expected. */
  tolerances?: { areaM2?: number; areaRelative?: number; lengthM?: number };
}

const ascii = (b: Uint8Array) =>
  Array.from(b, (c) => (c < 128 ? String.fromCharCode(c) : "?")).join("");
const fmt = (n: number, d = 3) => n.toFixed(d);

function exportFinding(x: ExportCheck): Finding {
  const head = ascii(x.head);
  const tail = ascii(x.tail);
  let ok = x.bytes > 0;
  let why = "non-empty file";
  if (x.kind === "ifc") {
    ok &&=
      head.startsWith("ISO-10303-21;") &&
      /FILE_SCHEMA\(\('IFC4'\)\)/.test(head) &&
      /END-ISO-10303-21;\s*$/.test(tail);
    why = "IFC4 STEP header, FILE_SCHEMA(('IFC4')) and END-ISO-10303-21";
  } else if (x.kind === "glb") {
    ok &&= head.startsWith("glTF");
    why = "GLB magic 'glTF'";
  } else if (x.kind.endsWith("_svg")) {
    ok &&= /<svg[\s>]/.test(head) && /<\/svg>\s*$/.test(tail);
    why = "SVG root element";
  }
  return {
    check: `export.${x.kind}`,
    severity: ok ? "info" : "error",
    message: ok
      ? `${x.kind} verified (${why}, ${x.bytes} bytes)`
      : `${x.kind} failed verification (${why})`,
  };
}

export function validateBuilding(input: BuildingValidationInput): DesignValidationReport {
  const { expected: e, measured: m } = input;
  const tolA = input.tolerances?.areaM2 ?? 0.001;
  const relA = input.tolerances?.areaRelative ?? 0.001;
  const tolL = input.tolerances?.lengthM ?? 0.001;
  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  add(
    m.ifcSchema === "IFC4" && m.schemaIssues.length === 0
      ? {
          check: "ifcSchema",
          severity: "info",
          message: "IFC4; ifcopenshell.validate reports no schema errors",
        }
      : {
          check: "ifcSchema",
          severity: "error",
          message: `IFC schema ${m.ifcSchema}; ${m.schemaIssues.length} schema error(s): ${m.schemaIssues.slice(0, 3).join(" | ")}`,
        },
  );
  add(
    m.lengthUnit === "METRE"
      ? {
          check: "units",
          severity: "info",
          message: "IFC project length unit is the metre; areas in m²",
        }
      : {
          check: "units",
          severity: "error",
          message: `IFC length unit is ${m.lengthUnit}, expected METRE (ADR-006)`,
        },
  );

  const missing: string[] = [];
  const free = e.freeForm;
  for (const [cls, min] of (free
    ? [
        ["IfcProject", 1],
        ["IfcSite", 1],
        ["IfcBuilding", 1],
      ]
    : [
        ["IfcProject", 1],
        ["IfcSite", 1],
        ["IfcBuilding", 1],
        ["IfcWall", 3],
        ["IfcSlab", 1],
        ["IfcRoof", 1],
      ]) as [string, number][])
    if ((m.counts[cls] ?? 0) < min) missing.push(`${cls} (${m.counts[cls] ?? 0} < ${min})`);
  if (m.storeys.length !== e.storeys.length)
    missing.push(`storeys: ${m.storeys.length} of ${e.storeys.length}`);
  const spaceBy = new Map(m.spaces.map((s) => [s.specId, s]));
  for (const r of e.rooms) if (!spaceBy.has(r.id)) missing.push(`IfcSpace for room ${r.id}`);
  if (free) {
    const built = new Map((m.elements ?? []).map((x) => [x.specId, x]));
    for (const el of free.elements) {
      const x = built.get(el.id);
      if (!x) missing.push(`element ${el.id} (${el.name}) has no body`);
      else if (!(x.volumeM3 > 1e-9))
        missing.push(`element ${el.id} (${el.name}) has no volume (fully cut away?)`);
    }
  }
  add(
    missing.length
      ? { check: "requiredObjects", severity: "error", message: `missing: ${missing.join(", ")}` }
      : {
          check: "requiredObjects",
          severity: "info",
          message: free
            ? `project, site, building, ${m.storeys.length} level(s), all ${free.elements.length} authored elements with solid bodies and one IfcSpace per space present`
            : `project, site, building, ${m.storeys.length} storey(s), ${m.counts.IfcWall} walls, slab, roof and one IfcSpace per room present`,
        },
  );

  for (const r of e.rooms) {
    const s = spaceBy.get(r.id);
    if (!s) continue;
    const tol = Math.max(tolA, relA * r.netM2);
    const ok = Math.abs(s.netAreaM2 - r.netM2) <= tol;
    add({
      check: `area.${r.id}`,
      severity: ok ? "info" : "error",
      message: ok
        ? `${r.name}: ${fmt(s.netAreaM2)} m² measured from the IFC space, expected ${fmt(r.netM2)} m²`
        : `${r.name}: ${fmt(s.netAreaM2)} m² measured, expected ${fmt(r.netM2)} m² (±${fmt(tol, 4)})`,
      expected: r.netM2,
      actual: s.netAreaM2,
    });
  }

  add(
    m.overlaps.length
      ? {
          check: "overlappingRooms",
          severity: "error",
          message: m.overlaps
            .map((o) => `${o.a} and ${o.b} overlap by ${fmt(o.areaM2, 4)} m²`)
            .join("; "),
        }
      : {
          check: "overlappingRooms",
          severity: "info",
          message: "no two spaces on a storey overlap",
        },
  );

  const byFill = new Map<string, MeasuredBuilding["openings"][number]>();
  for (const o of m.openings) for (const f of o.fillings) if (f.specId) byFill.set(f.specId, o);
  const openingProblems: string[] = [];
  for (const x of e.openings) {
    const o = byFill.get(x.id);
    if (!o) {
      openingProblems.push(`${x.id}: no IfcOpeningElement filled by it`);
      continue;
    }
    if (!o.hostedAlongWall || !o.hostedVertically)
      openingProblems.push(`${x.id}: opening extends outside its host wall ${o.host ?? "?"}`);
    if (!o.fillings.every((f) => f.withinOpening))
      openingProblems.push(`${x.id}: the ${x.kind} does not fit inside its opening`);
    if (o.widthM === undefined || Math.abs(o.widthM - x.widthM) > tolL)
      openingProblems.push(`${x.id}: width ${o.widthM ?? "?"} m, expected ${x.widthM} m`);
    if (o.heightM === undefined || Math.abs(o.heightM - x.heightM) > tolL)
      openingProblems.push(`${x.id}: height ${o.heightM ?? "?"} m, expected ${x.heightM} m`);
  }
  add(
    openingProblems.length
      ? { check: "openingsInHostWalls", severity: "error", message: openingProblems.join("; ") }
      : {
          check: "openingsInHostWalls",
          severity: "info",
          message: `${e.openings.length} opening(s): each inside its host wall, filled by its door or window, at the specified size`,
        },
  );

  const outside: string[] = [];
  // Free-form: curved surfaces are tessellated within 5 mm and cuts may remove material, so the
  // built extent must lie within the authored envelope (2 cm), not match it exactly.
  const tolB = free ? Math.max(tolL, 0.02) : tolL;
  for (let i = 0; i < 3; i++) {
    const axis = "xyz"[i];
    const lo = m.bboxMinM[i] ?? NaN;
    const hi = m.bboxMaxM[i] ?? NaN;
    if (
      free
        ? !(lo >= e.bbox.min[i]! - tolB && hi <= e.bbox.max[i]! + tolB && hi > lo)
        : Math.abs(lo - e.bbox.min[i]!) > tolL || Math.abs(hi - e.bbox.max[i]!) > tolL
    )
      outside.push(
        `${axis}: ${fmt(m.bboxMinM[i] ?? NaN)}…${fmt(m.bboxMaxM[i] ?? NaN)} m, expected ${fmt(e.bbox.min[i]!)}…${fmt(e.bbox.max[i]!)} m`,
      );
  }
  add(
    outside.length
      ? {
          check: "designBoundary",
          severity: "error",
          message: `built extent differs from the specified envelope: ${outside.join("; ")}`,
        }
      : {
          check: "designBoundary",
          severity: "info",
          message: free
            ? "everything built lies within the authored envelope of its elements"
            : "everything built lies exactly within the specified envelope (walls, slab, roof and overhang)",
          expected: [...e.bbox.min, ...e.bbox.max],
          actual: [...m.bboxMinM, ...m.bboxMaxM],
        },
  );

  if (e.stairs?.length || m.stairs?.length) {
    const problems: string[] = [];
    for (const x of e.stairs ?? []) {
      const st = (m.stairs ?? []).find((y) => y.specId === x.id);
      if (!st) problems.push(`${x.id}: no IfcStair`);
      else if (Math.abs(st.zMinM - x.zMinM) > tolL || Math.abs(st.zMaxM - x.zMaxM) > tolL)
        problems.push(
          `${x.id}: runs ${fmt(st.zMinM)}…${fmt(st.zMaxM)} m, expected ${fmt(x.zMinM)}…${fmt(x.zMaxM)} m`,
        );
    }
    add(
      problems.length
        ? { check: "stairs", severity: "error", message: problems.join("; ") }
        : {
            check: "stairs",
            severity: "info",
            message: `${e.stairs?.length ?? 0} stair(s) run from floor level to the floor above (${(m.stairs ?? []).map((x) => `${x.risers ?? "?"} risers`).join(", ")}); voids cut through the upper slab`,
          },
    );
  }
  const noMaterial = Object.entries(m.materials)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  add(
    noMaterial.length
      ? {
          check: "materials",
          severity: "warning",
          message: `no material on: ${noMaterial.join(", ")}`,
        }
      : {
          check: "materials",
          severity: "info",
          message: "every building element has an IFC material",
        },
  );
  add({
    check: "componentInterference",
    severity: "info",
    message: free
      ? "free-form elements are authored individually; space overlap, opening containment and element bodies are checked instead"
      : "walls meet at junctions by construction; room overlap and opening containment are checked instead",
  });
  for (const x of input.exports) add(exportFinding(x));

  const status = findings.some((f) => f.severity === "error")
    ? "validation_failed"
    : findings.some((f) => f.severity === "warning")
      ? "requires_engineering_review"
      : "geometry_validated";
  return { status, findings };
}
