import type { DesignSpecification } from "./spec.js";
import { resolveMechanicalComponents, type MechanicalRecipe } from "./mechanical.js";
import { fromMillimetres, toMillimetres, type LengthUnit } from "./units.js";

/**
 * Modifications of an existing design (Phase 2, §12 "operate on the existing revision").
 *
 * A change is described as a diff between the parent revision's specification and the
 * proposed one, in the flat parameter vocabulary the properties panel and the agent share.
 * The CAD adapter turns the diff into engine operations on the parent's native file:
 * parameter values are set in place, whole feature groups are added or removed.
 */

/** Groups of features the translator emits; a group is added or removed as a whole. */
export const FEATURE_GROUPS = ["body", "shell", "holes", "vents"] as const;
export type FeatureGroup = (typeof FEATURE_GROUPS)[number];

/** Which feature group each flat parameter key belongs to. */
export const PARAMETER_GROUP: Readonly<Record<string, FeatureGroup>> = {
  length: "body",
  width: "body",
  height: "body",
  thickness: "body",
  diameter: "body",
  cornerRadius: "body",
  chamferSize: "body",
  outerDiameter: "body",
  bottomLength: "body",
  leg1: "body",
  leg2: "body",
  bendRadius: "body",
  bottomWidth: "body",
  topLength: "body",
  topWidth: "body",
  diameter1: "body",
  length1: "body",
  diameter2: "body",
  length2: "body",
  diameter3: "body",
  length3: "body",
  diameter4: "body",
  length4: "body",
  innerDiameter: "body",
  wallThickness: "shell",
  holeDiameter: "holes",
  holeSpacingX: "holes",
  holeSpacingY: "holes",
  ventSlotCount: "vents",
  ventSlotWidth: "vents",
  ventSlotHeight: "vents",
};

/** Count-valued keys (everything else is a length). */
export const COUNT_PARAMETERS: ReadonlySet<string> = new Set(["ventSlotCount"]);

/** A recipe flattened to `key → value` (lengths in mm, counts as numbers). */
export function flattenRecipe(recipe: MechanicalRecipe): Record<string, number> {
  const out: Record<string, number> = {};
  switch (recipe.type) {
    case "box":
      Object.assign(out, { length: recipe.length, width: recipe.width, height: recipe.height });
      break;
    case "cylinder":
      Object.assign(out, { diameter: recipe.diameter, height: recipe.height });
      break;
    case "imported":
      if (recipe.thickness !== undefined) out.thickness = recipe.thickness;
      break;
    case "bentRod":
      Object.assign(out, {
        diameter: recipe.diameter,
        leg1: recipe.leg1,
        leg2: recipe.leg2,
        bendRadius: recipe.bendRadius,
      });
      break;
    case "taper":
      Object.assign(out, {
        bottomLength: recipe.bottomLength,
        bottomWidth: recipe.bottomWidth,
        topLength: recipe.topLength,
        topWidth: recipe.topWidth,
        height: recipe.height,
      });
      break;
    case "shaft":
      recipe.steps.forEach((st, i) =>
        Object.assign(out, { [`diameter${i + 1}`]: st.diameter, [`length${i + 1}`]: st.length }),
      );
      break;
    case "tube":
      Object.assign(out, {
        outerDiameter: recipe.outerDiameter,
        innerDiameter: recipe.innerDiameter,
        height: recipe.height,
      });
      break;
    case "plate":
      Object.assign(out, {
        length: recipe.length,
        width: recipe.width,
        thickness: recipe.thickness,
      });
      break;
    case "enclosure":
      Object.assign(out, {
        length: recipe.length,
        width: recipe.width,
        height: recipe.height,
        wallThickness: recipe.wallThickness,
      });
      if (recipe.ventilation) {
        out.ventSlotCount = recipe.ventilation.slotCount;
        out.ventSlotWidth = recipe.ventilation.slotWidth;
        out.ventSlotHeight = recipe.ventilation.slotHeight;
      }
      break;
  }
  if ("mountingHoles" in recipe && recipe.mountingHoles) {
    out.holeDiameter = recipe.mountingHoles.diameter;
    out.holeSpacingX = recipe.mountingHoles.spacingX;
    out.holeSpacingY = recipe.mountingHoles.spacingY;
  }
  return out;
}

/** The feature groups a recipe has. */
export function recipeGroups(recipe: MechanicalRecipe): FeatureGroup[] {
  const present = new Set(Object.keys(flattenRecipe(recipe)).map((k) => PARAMETER_GROUP[k]!));
  return FEATURE_GROUPS.filter((g) => present.has(g));
}

export interface ParameterChange {
  key: string;
  group: FeatureGroup;
  /** mm for lengths, a plain number for counts; undefined when the key is new or removed. */
  from?: number;
  to?: number;
}

export interface SpecDiff {
  componentId: string;
  typeChanged: boolean;
  fromType: string;
  toType: string;
  /** Value changes of keys present on both sides. */
  changed: ParameterChange[];
  addedGroups: FeatureGroup[];
  removedGroups: FeatureGroup[];
  /** Every key whose value differs, including those of added and removed groups. */
  all: ParameterChange[];
  materialChanged: boolean;
  /** True when nothing that reaches the engine differs. */
  empty: boolean;
}

export type DiffResult = { ok: true; diff: SpecDiff } | { ok: false; reason: string };

const EPS = 1e-9;

/** Material name of the (single) component, if the spec states one. */
export function componentMaterial(
  spec: DesignSpecification,
): { name: string; densityGPerCm3?: number } | undefined {
  const c = spec.components[0];
  if (!c?.materialId) return undefined;
  const m = spec.materials.find((x) => x.id === c.materialId);
  return m
    ? { name: m.name, ...(m.densityGPerCm3 ? { densityGPerCm3: m.densityGPerCm3 } : {}) }
    : undefined;
}

/**
 * Compare two buildable specifications. Fails (with a reason a user can read) when either
 * side does not resolve or the component identity changed, because then there is no
 * existing model to modify.
 */
export function diffSpecifications(
  parent: DesignSpecification,
  next: DesignSpecification,
): DiffResult {
  const rounded = (sp: DesignSpecification) =>
    sp.components.some(
      (c) =>
        c.parameters.cornerRadius !== undefined ||
        c.parameters.chamferSize !== undefined ||
        c.type === "tube" ||
        c.type === "shaft" ||
        c.type === "taper" ||
        c.type === "bentRod" ||
        c.type === "imported",
    ) || sp.parameters.cornerRadius !== undefined;
  // Free-form parts (Phase 9/10) have no flat parameters to compare: any change to their
  // operations is a rebuild from the edited steps (identical steps fall through to NO_CHANGE).
  const free = (sp: DesignSpecification) => sp.components.some((c) => c.type === "form");
  if (
    (free(parent) || free(next)) &&
    JSON.stringify(parent.components) !== JSON.stringify(next.components)
  )
    return { ok: false, reason: "free-form parts are rebuilt from their edited steps" };
  if (rounded(parent) || rounded(next))
    return {
      ok: false,
      reason: "parts with rounded corners are rebuilt (point-picked fillet edges)",
    };
  if (parent.components.length > 1 || next.components.length > 1)
    return {
      ok: false,
      reason: "assemblies are rebuilt from the specification (no in-place diff yet)",
    };
  const a = resolveMechanicalComponents(parent);
  const b = resolveMechanicalComponents(next);
  if (!a.ok) return { ok: false, reason: "the parent revision's specification does not resolve" };
  if (!b.ok)
    return {
      ok: false,
      reason: b.issues.map((i) => `${i.path}: ${i.message}`).join("; "),
    };
  const pa = a.components[0]!;
  const pb = b.components[0]!;
  if (pa.id !== pb.id) {
    return {
      ok: false,
      reason: `the component changed from "${pa.id}" to "${pb.id}"; that is a new design, not a modification`,
    };
  }
  const fa = flattenRecipe(pa.recipe);
  const fb = flattenRecipe(pb.recipe);
  const ga = new Set(recipeGroups(pa.recipe));
  const gb = new Set(recipeGroups(pb.recipe));
  const all: ParameterChange[] = [];
  const changed: ParameterChange[] = [];
  for (const key of new Set([...Object.keys(fa), ...Object.keys(fb)])) {
    const from = fa[key];
    const to = fb[key];
    if (from !== undefined && to !== undefined && Math.abs(from - to) <= EPS) continue;
    const change: ParameterChange = {
      key,
      group: PARAMETER_GROUP[key]!,
      ...(from !== undefined ? { from } : {}),
      ...(to !== undefined ? { to } : {}),
    };
    all.push(change);
    if (from !== undefined && to !== undefined) changed.push(change);
  }
  const ma = componentMaterial(parent)?.name ?? null;
  const mb = componentMaterial(next)?.name ?? null;
  const typeChanged = pa.recipe.type !== pb.recipe.type;
  const diff: SpecDiff = {
    componentId: pb.id,
    typeChanged,
    fromType: pa.recipe.type,
    toType: pb.recipe.type,
    changed,
    addedGroups: FEATURE_GROUPS.filter((g) => gb.has(g) && !ga.has(g)),
    removedGroups: FEATURE_GROUPS.filter((g) => ga.has(g) && !gb.has(g)),
    all,
    materialChanged: ma !== mb,
    empty: false,
  };
  diff.empty = !typeChanged && all.length === 0 && !diff.materialChanged;
  return { ok: true, diff };
}

export interface ParameterEdit {
  key: string;
  /** Number in `unit`; `null` removes the key (and so, with its group, the feature). */
  value: number | null;
  /** Unit the user typed; ignored for counts. Default: the spec's units. */
  unit?: LengthUnit;
}

/**
 * Apply parameter edits from the properties panel to a specification (§5.3, 2.2.2).
 * Lengths are converted from the unit the user typed into the spec's units through the
 * conversion rules in units.ts; the result still has to pass `checkSpecification`.
 */
export function applyParameterEdits(
  spec: DesignSpecification,
  edits: ParameterEdit[],
): DesignSpecification {
  // A specification is plain JSON (validated by zod), so a JSON round trip is an exact copy.
  const next = JSON.parse(JSON.stringify(spec)) as DesignSpecification;
  const c = next.components[0];
  if (!c) return next;
  let params = { ...c.parameters };
  const without = <T>(o: Record<string, T>, key: string) =>
    Object.fromEntries(Object.entries(o).filter(([k]) => k !== key));
  for (const e of edits) {
    if (!(e.key in PARAMETER_GROUP)) throw new RangeError(`unknown parameter "${e.key}"`);
    if (e.value === null) {
      params = without(params, e.key);
      next.parameters = without(next.parameters, e.key);
      continue;
    }
    if (COUNT_PARAMETERS.has(e.key)) {
      params[e.key] = { kind: "count", value: e.value };
    } else {
      const mm = toMillimetres(e.value, e.unit ?? next.units);
      params[e.key] = roundTo(fromMillimetres(mm, next.units), 9);
    }
  }
  c.parameters = params;
  return next;
}

/** One edit made on the canvas (Phase 8): a parameter, a placement or a quantity. */
export type ComponentEdit =
  | { componentId: string; op: "param"; key: string; value: number | null; unit?: LengthUnit }
  | {
      componentId: string;
      op: "placement";
      /** Position in `unit` (default: the spec's units). */
      position?: [number, number, number];
      unit?: LengthUnit;
      rotation?: { axis: "X" | "Y" | "Z"; angleDeg: 0 | 90 | 180 | 270 } | null;
    }
  | { componentId: string; op: "quantity"; quantity: number }
  /** Phase 10: replace a free-form part's operations (checked by the resolver afterwards). */
  | { componentId: string; op: "form"; operations: unknown[] };

/**
 * Apply canvas edits (Phase 8) to any component of a specification. Values are checked here
 * (finite, positive where required, integer quantities); the result must still pass
 * `checkSpecification` before anything is built.
 */
export function applyComponentEdits(
  spec: DesignSpecification,
  edits: ComponentEdit[],
): DesignSpecification {
  const next = JSON.parse(JSON.stringify(spec)) as DesignSpecification;
  for (const e of edits) {
    const c = next.components.find((x) => x.id === e.componentId);
    if (!c) throw new RangeError(`unknown component "${e.componentId}"`);
    if (e.op === "param") {
      if (!(e.key in PARAMETER_GROUP)) throw new RangeError(`unknown parameter "${e.key}"`);
      if (e.value === null) {
        c.parameters = Object.fromEntries(
          Object.entries(c.parameters).filter(([k]) => k !== e.key),
        );
        continue;
      }
      if (!(Number.isFinite(e.value) && e.value > 0))
        throw new RangeError(`${e.key} must be a number greater than zero`);
      if (COUNT_PARAMETERS.has(e.key)) {
        if (!Number.isInteger(e.value)) throw new RangeError(`${e.key} must be a whole number`);
        c.parameters = { ...c.parameters, [e.key]: { kind: "count", value: e.value } };
      } else {
        const mm = toMillimetres(e.value, e.unit ?? next.units);
        c.parameters = { ...c.parameters, [e.key]: roundTo(fromMillimetres(mm, next.units), 9) };
      }
    } else if (e.op === "form") {
      if (c.type !== "form") throw new RangeError(`"${e.componentId}" is not a free-form part`);
      if (!Array.isArray(e.operations) || e.operations.length < 1 || e.operations.length > 60)
        throw new RangeError("a free-form part has 1 to 60 operations");
      c.form = { operations: JSON.parse(JSON.stringify(e.operations)) as unknown[] };
    } else if (e.op === "quantity") {
      if (!(Number.isInteger(e.quantity) && e.quantity >= 1 && e.quantity <= 10000))
        throw new RangeError("quantity must be a whole number from 1 to 10000");
      c.quantity = e.quantity;
    } else {
      const placement = { position: [0, 0, 0] as [number, number, number], ...(c.placement ?? {}) };
      if (e.position) {
        if (!e.position.every(Number.isFinite)) throw new RangeError("position must be finite");
        placement.position = e.position.map((v) =>
          roundTo(fromMillimetres(toMillimetres(v, e.unit ?? next.units), next.units), 9),
        ) as [number, number, number];
      }
      if (e.rotation === null) delete (placement as { rotation?: unknown }).rotation;
      else if (e.rotation) placement.rotation = e.rotation;
      c.placement = placement;
    }
  }
  return next;
}

/** A short human summary of canvas edits, for the revision's requirement text. */
export function describeComponentEdits(edits: ComponentEdit[]): string {
  return edits
    .map((e) => {
      if (e.op === "param")
        return `${e.componentId}.${e.key}=${e.value === null ? "removed" : `${e.value}${e.unit ? " " + e.unit : ""}`}`;
      if (e.op === "quantity") return `${e.componentId} quantity=${e.quantity}`;
      if (e.op === "form")
        return `${e.componentId} operations edited (${e.operations.length} steps)`;
      const parts: string[] = [];
      if (e.position) parts.push(`at (${e.position.join(", ")})${e.unit ? " " + e.unit : ""}`);
      if (e.rotation === null) parts.push("rotation cleared");
      else if (e.rotation) parts.push(`rotated ${e.rotation.angleDeg}° about ${e.rotation.axis}`);
      return `${e.componentId} ${parts.join(", ") || "placement unchanged"}`;
    })
    .join("; ");
}

function roundTo(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

/**
 * Change impact (Phase 4, 4.7.1): which parts depend, directly or through others, on the parts
 * that change. Edges come from the specification's relationships: "mountedOn"/"attachedTo"/
 * "partOf" make the source depend on the target; "connectsTo"/"adjacentTo" work both ways.
 */
export function changeImpact(
  spec: {
    components: { id: string }[];
    relationships: { type: string; source: string; target: string }[];
  },
  changed: string[],
): { id: string; via: string[] }[] {
  const dependents = new Map<string, string[]>();
  const link = (from: string, to: string) =>
    dependents.set(from, [...(dependents.get(from) ?? []), to]);
  for (const r of spec.relationships) {
    if (["mountedOn", "attachedTo", "partOf", "contains"].includes(r.type)) {
      // "contains" is the other way round: the container's change affects its contents.
      if (r.type === "contains") link(r.source, r.target);
      else link(r.target, r.source);
    } else {
      link(r.source, r.target);
      link(r.target, r.source);
    }
  }
  const out: { id: string; via: string[] }[] = [];
  const seen = new Set(changed);
  const queue = changed.map((id) => ({ id, via: [id] }));
  while (queue.length) {
    const { id, via } = queue.shift()!;
    for (const next of dependents.get(id) ?? []) {
      if (seen.has(next)) continue;
      seen.add(next);
      out.push({ id: next, via: [...via, next] });
      queue.push({ id: next, via: [...via, next] });
    }
  }
  return out;
}
