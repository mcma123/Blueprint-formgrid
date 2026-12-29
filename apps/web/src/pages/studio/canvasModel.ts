import {
  applyComponentEdits,
  flattenRecipe,
  parseDesignSpecification,
  resolveMechanicalComponents,
  type ComponentEdit,
  type DesignSpecification,
  type ResolvedComponent,
} from "@formgrid/design-schema";
import type { CadPoint } from "../../components/viewer/ModelViewer";
import type { RevisionDetail } from "./types";

/**
 * Canvas editing (Phase 8): which part of the revision on screen a handle edits, and where the
 * handles go. Positions come from the engine's measured boxes (never from a guess about how the
 * engine builds a part); the spec only says which parameter each axis drives. An axis gets a
 * drag handle only when the measured box shows how it grows (from its start, or about its
 * centre); otherwise the value can still be typed.
 */

export interface EditAxis {
  key: string;
  label: string;
  /** CAD axes this value spans (a diameter spans X and Y). */
  axes: (0 | 1 | 2)[];
  valueMm: number;
  anchor: "min" | "center" | null;
}

export interface EditTarget {
  componentId: string;
  name: string;
  type: string;
  min: CadPoint;
  max: CadPoint;
  axes: EditAxis[];
  /** Every flat parameter of the part (mm, or counts), for typed editing. */
  values: Record<string, number>;
  quantity: number;
  /** Assembly placement (mm); undefined for a single part. */
  position?: CadPoint;
  rotation?: { axis: "X" | "Y" | "Z"; angleDeg: 0 | 90 | 180 | 270 };
  /** Why handles are off for this part, if they are. */
  handlesOff?: string;
}

const AXIS_KEYS: Record<string, { key: string; axes: (0 | 1 | 2)[] }[]> = {
  box: [
    { key: "length", axes: [0] },
    { key: "width", axes: [1] },
    { key: "height", axes: [2] },
  ],
  enclosure: [
    { key: "length", axes: [0] },
    { key: "width", axes: [1] },
    { key: "height", axes: [2] },
  ],
  plate: [
    { key: "length", axes: [0] },
    { key: "width", axes: [1] },
    { key: "thickness", axes: [2] },
  ],
  cylinder: [
    { key: "diameter", axes: [0, 1] },
    { key: "height", axes: [2] },
  ],
  tube: [
    { key: "outerDiameter", axes: [0, 1] },
    { key: "height", axes: [2] },
  ],
};

export const PARAM_LABEL: Record<string, string> = {
  length: "Length",
  width: "Width",
  height: "Height",
  thickness: "Thickness",
  diameter: "Diameter",
  outerDiameter: "Outer Ø",
  innerDiameter: "Inner Ø",
  wallThickness: "Wall",
  holeDiameter: "Hole Ø",
  holeSpacingX: "Hole spacing X",
  holeSpacingY: "Hole spacing Y",
  ventSlotCount: "Vent slots",
  ventSlotWidth: "Slot width",
  ventSlotHeight: "Slot height",
};

export function parseSpec(raw: unknown): DesignSpecification | null {
  const r = parseDesignSpecification(raw);
  return r.ok ? r.spec : null;
}

function resolved(spec: DesignSpecification | null): ResolvedComponent[] {
  if (!spec) return [];
  const r = resolveMechanicalComponents(spec);
  return r.ok ? r.components : [];
}

/** The component a picked GLB body belongs to (single part: the only one). */
export function componentForBody(
  revision: RevisionDetail | null | undefined,
  spec: DesignSpecification | null,
  body: string | null,
): string | null {
  if (!spec || !revision) return null;
  if (spec.components.length === 1) return spec.components[0]!.id;
  if (!body) return null;
  const parts = revision.assembly?.parts ?? [];
  const p =
    parts.find((x) => x.bodyName === body) ??
    parts.find((x) => body.startsWith(x.bodyName) || x.bodyName.startsWith(body));
  return p?.id ?? null;
}

const near = (a: number, b: number, size: number) => Math.abs(a - b) <= Math.max(0.01, size * 0.01);

/** Handles and values for one component of the revision on screen. */
export function editTargetFor(
  revision: RevisionDetail | null | undefined,
  spec: DesignSpecification | null,
  componentId: string | null,
): EditTarget | null {
  if (!revision || !componentId) return null;
  const c = resolved(spec).find((x) => x.id === componentId);
  if (!c) return null;
  const part = revision.assembly?.parts.find((p) => p.id === componentId);
  const min = (part?.bboxMin ?? revision.measured.bboxMin) as CadPoint;
  const max = (part?.bboxMax ?? revision.measured.bboxMax) as CadPoint;
  const pos: CadPoint = c.placement?.position ?? [0, 0, 0];
  const values = flattenRecipe(c.recipe);
  const rotated = (c.placement?.rotation?.angleDeg ?? 0) !== 0;
  const axes: EditAxis[] = (AXIS_KEYS[c.recipe.type] ?? [])
    .filter((a) => values[a.key] !== undefined)
    .map((a) => {
      const anchors = a.axes.map((i) => {
        const size = max[i] - min[i];
        if (near(min[i], pos[i], size)) return "min" as const;
        if (near((min[i] + max[i]) / 2, pos[i], size)) return "center" as const;
        return null;
      });
      const anchor = anchors.every((x) => x === anchors[0]) ? anchors[0]! : null;
      return {
        key: a.key,
        label: PARAM_LABEL[a.key] ?? a.key,
        axes: a.axes,
        valueMm: values[a.key]!,
        anchor: rotated ? null : anchor,
      };
    });
  return {
    componentId,
    name: c.name,
    type: c.recipe.type,
    min,
    max,
    axes,
    values,
    quantity: c.quantity,
    ...(revision.assembly ? { position: pos } : {}),
    ...(c.placement?.rotation ? { rotation: c.placement.rotation } : {}),
    ...(rotated
      ? { handlesOff: "rotated part: type the values" }
      : axes.some((a) => a.anchor === null)
        ? { handlesOff: "some sizes can only be typed for this part" }
        : {}),
  };
}

/** The outline of the edited part: measured box, resized and moved by the pending edits. */
export function previewBox(
  target: EditTarget,
  preview: DesignSpecification | null,
): { min: CadPoint; max: CadPoint; changed: boolean } {
  const c = resolved(preview).find((x) => x.id === target.componentId);
  const min: CadPoint = [...target.min];
  const max: CadPoint = [...target.max];
  let changed = false;
  if (!c) return { min, max, changed };
  const values = flattenRecipe(c.recipe);
  for (const a of target.axes) {
    const v = values[a.key];
    if (v === undefined || a.anchor === null || Math.abs(v - a.valueMm) < 1e-9) continue;
    changed = true;
    for (const i of a.axes) {
      if (a.anchor === "min") max[i] = min[i] + v;
      else {
        const mid = (min[i] + max[i]) / 2;
        min[i] = mid - v / 2;
        max[i] = mid + v / 2;
      }
    }
  }
  const p0 = target.position;
  const p1 = c.placement?.position;
  if (p0 && p1) {
    for (const i of [0, 1, 2] as const) {
      const d = p1[i] - p0[i];
      if (Math.abs(d) > 1e-9) changed = true;
      min[i] += d;
      max[i] += d;
    }
  }
  if (
    (c.placement?.rotation?.angleDeg ?? 0) !== (target.rotation?.angleDeg ?? 0) ||
    (c.placement?.rotation?.axis ?? "Z") !== (target.rotation?.axis ?? "Z") ||
    c.quantity !== target.quantity
  )
    changed = true;
  // Sizes that changed but have no anchor still count as a change (shown in the panel).
  if (Object.entries(values).some(([k, v]) => Math.abs(v - (target.values[k] ?? v)) > 1e-9))
    changed = true;
  return { min, max, changed };
}

/**
 * Merge an edit into the pending list: a later edit of the same value replaces the earlier one,
 * so the batch sent to the backend has one entry per value.
 */
export function mergeEdit(list: ComponentEdit[], e: ComponentEdit): ComponentEdit[] {
  const same = (x: ComponentEdit) =>
    x.componentId === e.componentId &&
    x.op === e.op &&
    (x.op !== "param" || (e.op === "param" && x.key === e.key)) &&
    (x.op !== "placement" ||
      (e.op === "placement" && (x.position !== undefined) === (e.position !== undefined)));
  return [...list.filter((x) => !same(x)), e];
}

/** Apply the pending edits for the preview, with the same checks the backend runs first. */
export function previewSpec(
  base: DesignSpecification | null,
  edits: ComponentEdit[],
): { spec: DesignSpecification | null; problems: string[] } {
  if (!base || edits.length === 0) return { spec: base, problems: [] };
  try {
    const next = applyComponentEdits(base, edits);
    const parsed = parseDesignSpecification(next);
    if (!parsed.ok) return { spec: null, problems: parsed.issues.map((i) => i.message) };
    const r = resolveMechanicalComponents(parsed.spec);
    if (!r.ok) return { spec: null, problems: r.issues.map((i) => i.message) };
    return { spec: parsed.spec, problems: [] };
  } catch (e) {
    return { spec: null, problems: [e instanceof Error ? e.message : String(e)] };
  }
}

export function describeEdit(e: ComponentEdit, name: string): string {
  if (e.op === "param")
    return `${name}: ${PARAM_LABEL[e.key] ?? e.key} ${e.value === null ? "removed" : `${+(+e.value).toFixed(3)} ${e.unit ?? "mm"}`}`;
  if (e.op === "quantity") return `${name}: quantity ${e.quantity}`;
  if (e.op === "form") return `${name}: ${e.operations.length} free-form steps edited`;
  if (e.position)
    return `${name}: moved to (${e.position.map((v) => +v.toFixed(2)).join(", ")}) mm`;
  return `${name}: rotation ${e.rotation ? `${e.rotation.angleDeg}° about ${e.rotation.axis}` : "cleared"}`;
}
