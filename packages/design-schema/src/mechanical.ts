import { z } from "zod";
import type { DesignSpecification } from "./spec.js";
import { toMillimetres, type LengthUnit } from "./units.js";
import { formPartRecipeSchema, scaleFormOperations } from "./form-part.js";

/**
 * Mechanical component recipes (Phase 1).
 *
 * A recipe is the typed, dimension-checked form of one `components[]` entry whose `type`
 * the CAD translator knows how to build. Values here are always millimetres: the
 * resolver converts from the spec's `units` before validation.
 *
 * Only these component types are buildable in Phase 1. Anything else is reported back to
 * the user as unsupported; it is never approximated.
 */

export const MECHANICAL_COMPONENT_TYPES = [
  "box",
  "enclosure",
  "plate",
  "cylinder",
  "tube",
  "shaft",
  "taper",
  "bentRod",
  "imported",
  /** Phase 9: free-form, authored operation by operation (form-part.ts). */
  "form",
] as const;
export type MechanicalComponentType = (typeof MECHANICAL_COMPONENT_TYPES)[number];

const mm = z
  .number()
  .refine(Number.isFinite, "must be finite")
  .refine((n) => n > 0, "must be > 0");

export const boxRecipeSchema = z
  .object({
    type: z.literal("box"),
    length: mm,
    width: mm,
    height: mm,
    /** Rounded vertical edges (Phase 4, engine fillet); must be less than half the shorter side. */
    cornerRadius: mm.optional(),
    /** Bevelled vertical edges (Phase 4, engine chamfer); not together with cornerRadius. */
    chamferSize: mm.optional(),
  })
  .refine((r) => r.cornerRadius === undefined || 2 * r.cornerRadius < Math.min(r.length, r.width), {
    message: "the corner radius must be less than half the shorter side",
    path: ["cornerRadius"],
  })
  .refine(
    (r) =>
      r.chamferSize === undefined ||
      (2 * r.chamferSize < Math.min(r.length, r.width) && r.cornerRadius === undefined),
    {
      message:
        "the chamfer must be less than half the shorter side, and not combined with a corner radius",
      path: ["chamferSize"],
    },
  );

export const mountingHolePatternSchema = z.object({
  /** Clearance diameter, e.g. 2.7 mm for M2.5. */
  diameter: mm,
  /** Centre-to-centre spacing along X and Y of a 4-hole rectangular pattern, centred on the floor. */
  spacingX: mm,
  spacingY: mm,
});

export const ventilationSchema = z.object({
  /** Slots per long side wall (both ±Y walls get the same set). */
  slotCount: z.number().int().min(1).max(40),
  /** Slot size along X. Slots are spaced at twice this pitch. */
  slotWidth: mm,
  /** Slot size along Z, centred between the floor and the open top. */
  slotHeight: mm,
});

export const enclosureRecipeSchema = z
  .object({
    type: z.literal("enclosure"),
    length: mm,
    width: mm,
    height: mm,
    wallThickness: mm,
    mountingHoles: mountingHolePatternSchema.optional(),
    ventilation: ventilationSchema.optional(),
  })
  .superRefine((r, ctx) => {
    const innerL = r.length - 2 * r.wallThickness;
    const innerW = r.width - 2 * r.wallThickness;
    const innerH = r.height - r.wallThickness;
    if (innerL <= 0 || innerW <= 0 || innerH <= 0) {
      ctx.addIssue({
        code: "custom",
        path: ["wallThickness"],
        message: `wall thickness ${r.wallThickness} mm leaves no interior in a ${r.length}×${r.width}×${r.height} mm enclosure`,
      });
      return;
    }
    const h = r.mountingHoles;
    if (h) {
      if (h.spacingX + h.diameter >= innerL || h.spacingY + h.diameter >= innerW) {
        ctx.addIssue({
          code: "custom",
          path: ["mountingHoles"],
          message: `a ${h.spacingX}×${h.spacingY} mm hole pattern (Ø${h.diameter}) does not fit the ${innerL}×${innerW} mm floor`,
        });
      }
    }
    const v = r.ventilation;
    if (v) {
      const span = (2 * v.slotCount - 1) * v.slotWidth;
      if (span >= innerL) {
        ctx.addIssue({
          code: "custom",
          path: ["ventilation"],
          message: `${v.slotCount} slots of ${v.slotWidth} mm need ${span} mm, but the wall is ${innerL} mm long inside`,
        });
      }
      if (v.slotHeight >= innerH - 2) {
        ctx.addIssue({
          code: "custom",
          path: ["ventilation", "slotHeight"],
          message: `slot height ${v.slotHeight} mm must leave at least 1 mm above and below inside a ${innerH} mm high wall`,
        });
      }
    }
  });

export const plateRecipeSchema = z
  .object({
    type: z.literal("plate"),
    length: mm,
    width: mm,
    thickness: mm,
    mountingHoles: mountingHolePatternSchema.optional(),
    cornerRadius: mm.optional(),
    chamferSize: mm.optional(),
  })
  .superRefine((r, ctx) => {
    if (
      r.chamferSize !== undefined &&
      (2 * r.chamferSize >= Math.min(r.length, r.width) || r.cornerRadius !== undefined)
    )
      ctx.addIssue({
        code: "custom",
        path: ["chamferSize"],
        message:
          "the chamfer must be less than half the shorter side, and not combined with a corner radius",
      });
    if (r.cornerRadius !== undefined && 2 * r.cornerRadius >= Math.min(r.length, r.width))
      ctx.addIssue({
        code: "custom",
        path: ["cornerRadius"],
        message: "the corner radius must be less than half the shorter side",
      });
    const h = r.mountingHoles;
    if (h && (h.spacingX + h.diameter >= r.length || h.spacingY + h.diameter >= r.width)) {
      ctx.addIssue({
        code: "custom",
        path: ["mountingHoles"],
        message: `a ${h.spacingX}×${h.spacingY} mm hole pattern does not fit a ${r.length}×${r.width} mm plate`,
      });
    }
  });

export const cylinderRecipeSchema = z.object({
  type: z.literal("cylinder"),
  diameter: mm,
  height: mm,
});

/** A tube (Phase 4): a cylinder with a coaxial bore, made with an engine boolean cut. */
export const tubeRecipeSchema = z
  .object({ type: z.literal("tube"), outerDiameter: mm, innerDiameter: mm, height: mm })
  .refine((r) => r.innerDiameter < r.outerDiameter, {
    message: "the bore must be smaller than the outside diameter",
    path: ["innerDiameter"],
  });

/** A stepped shaft (Phase 4): up to 4 coaxial steps along +Z, made by an engine revolve. */
export const shaftRecipeSchema = z.object({
  type: z.literal("shaft"),
  steps: z
    .array(z.object({ diameter: mm, length: mm }))
    .min(1)
    .max(4),
});

/** A tapered block (Phase 4): a loft from a bottom rectangle to a top rectangle, centred on Z. */
export const taperRecipeSchema = z.object({
  type: z.literal("taper"),
  bottomLength: mm,
  bottomWidth: mm,
  topLength: mm,
  topWidth: mm,
  height: mm,
});

/**
 * A bent rod (Phase 4, sweep): a round bar up leg1 along Z, a quarter bend of bendRadius, then
 * leg2 along X. Legs are measured to where the two centre lines meet.
 */
export const bentRodRecipeSchema = z
  .object({ type: z.literal("bentRod"), diameter: mm, leg1: mm, leg2: mm, bendRadius: mm })
  .refine((r) => 2 * r.bendRadius >= r.diameter, {
    message:
      "the bend radius must be at least half the diameter (the bar would fold through itself)",
    path: ["bendRadius"],
  })
  .refine((r) => r.bendRadius < r.leg1 && r.bendRadius < r.leg2, {
    message: "the bend radius must be shorter than both legs",
    path: ["bendRadius"],
  });

/** An imported part (4.9.1): geometry from a file; a DXF outline is extruded by `thickness`. */
export const importedRecipeSchema = z
  .object({
    type: z.literal("imported"),
    format: z.enum(["step", "iges", "stl", "obj", "dxf"]),
    thickness: mm.optional(),
  })
  .refine((r) => r.format !== "dxf" || r.thickness !== undefined, {
    message: "a DXF outline needs a thickness to extrude",
    path: ["thickness"],
  });

export const mechanicalRecipeSchema = z.union([
  boxRecipeSchema,
  enclosureRecipeSchema,
  plateRecipeSchema,
  cylinderRecipeSchema,
  tubeRecipeSchema,
  shaftRecipeSchema,
  taperRecipeSchema,
  bentRodRecipeSchema,
  importedRecipeSchema,
  formPartRecipeSchema,
]);
export type MechanicalRecipe = z.infer<typeof mechanicalRecipeSchema>;

const RECIPE_SCHEMAS = {
  box: boxRecipeSchema,
  enclosure: enclosureRecipeSchema,
  plate: plateRecipeSchema,
  cylinder: cylinderRecipeSchema,
  tube: tubeRecipeSchema,
  shaft: shaftRecipeSchema,
  taper: taperRecipeSchema,
  bentRod: bentRodRecipeSchema,
  imported: importedRecipeSchema,
  form: formPartRecipeSchema,
} as const satisfies Record<MechanicalComponentType, z.ZodType>;
export type EnclosureRecipe = z.infer<typeof enclosureRecipeSchema>;

export interface ResolvedComponent {
  id: string;
  name: string;
  recipe: MechanicalRecipe;
  /** Assembly placement in mm (absent: at the origin). */
  placement?: {
    position: [number, number, number];
    rotation?: { axis: "X" | "Y" | "Z"; angleDeg: 0 | 90 | 180 | 270 };
  };
  quantity: number;
}

/** Degrees of freedom a joint leaves its moving part (b) when the other part is fixed. */
export const JOINT_DOF: Record<string, number> = {
  rigid: 0,
  revolute: 1,
  slider: 1,
  cylindrical: 2,
  planar: 3,
  ball: 3,
};

/** Assemblies (Phase 4): at most this many parts per design. */
export const MAX_ASSEMBLY_COMPONENTS = 12;

export type ResolveResult =
  | { ok: true; components: ResolvedComponent[] }
  | { ok: false; issues: { path: string; message: string }[] };

type ParamValue = DesignSpecification["components"][number]["parameters"][string];

function lengthMm(p: ParamValue | undefined, units: LengthUnit): number | undefined {
  if (p === undefined) return undefined;
  if (typeof p === "number") return toMillimetres(p, units);
  if (p.kind === "length" || p.kind === "offset") return toMillimetres(p.value, p.unit ?? units);
  return undefined;
}

function countValue(p: ParamValue | undefined): number | undefined {
  if (p === undefined) return undefined;
  if (typeof p === "number") return p;
  return p.kind === "count" || p.kind === "scalar" ? p.value : undefined;
}

/**
 * Reads a component's flat parameter map into a recipe, converting lengths to mm.
 *
 * Parameter names (flat, so the LLM and the properties panel use one vocabulary):
 * - box: length, width, height
 * - enclosure: length, width, height, wallThickness,
 *   holeDiameter + holeSpacingX + holeSpacingY (all three or none),
 *   ventSlotCount + ventSlotWidth + ventSlotHeight (all three or none)
 * - plate: length, width, thickness, holeDiameter + holeSpacingX + holeSpacingY
 * - cylinder: diameter, height
 *
 * A component parameter may also name a spec-level parameter by the same key; the
 * component's own value wins.
 */
export function resolveMechanicalComponents(spec: DesignSpecification): ResolveResult {
  const issues: { path: string; message: string }[] = [];
  const components: ResolvedComponent[] = [];

  spec.components.forEach((c, i) => {
    if (!(MECHANICAL_COMPONENT_TYPES as readonly string[]).includes(c.type)) {
      issues.push({
        path: `components.${i}.type`,
        message: `component type "${c.type}" cannot be built yet; supported: ${MECHANICAL_COMPONENT_TYPES.join(", ")}`,
      });
      return;
    }
    if (c.type === "imported" && (spec.components.length > 1 || !c.source)) {
      issues.push({
        path: `components.${i}`,
        message: c.source
          ? "an imported part is built on its own for now, not inside an assembly"
          : "an imported part needs its source file",
      });
      return;
    }
    if (c.type === "form" && !c.form) {
      issues.push({ path: `components.${i}.form`, message: "a form part needs its operations" });
      return;
    }
    if (c.type !== "imported" && c.source) {
      issues.push({
        path: `components.${i}.source`,
        message: "only imported parts have a source file",
      });
      return;
    }
    const get = (k: string) => c.parameters[k] ?? spec.parameters[k];
    const L = (k: string) => lengthMm(get(k), spec.units);
    const groupOrNone = <T>(keys: string[], build: () => T): T | undefined => {
      const present = keys.filter((k) => get(k) !== undefined);
      if (present.length === 0) return undefined;
      if (present.length !== keys.length) {
        issues.push({
          path: `components.${i}.parameters`,
          message: `give all of ${keys.join(", ")} or none (missing: ${keys.filter((k) => !present.includes(k)).join(", ")})`,
        });
        return undefined;
      }
      return build();
    };

    let raw: Record<string, unknown>;
    switch (c.type as MechanicalComponentType) {
      case "box":
        raw = {
          type: "box",
          length: L("length"),
          width: L("width"),
          height: L("height"),
          ...(get("cornerRadius") !== undefined ? { cornerRadius: L("cornerRadius") } : {}),
          ...(get("chamferSize") !== undefined ? { chamferSize: L("chamferSize") } : {}),
        };
        break;
      case "cylinder":
        raw = { type: "cylinder", diameter: L("diameter"), height: L("height") };
        break;
      case "form":
        raw = {
          type: "form",
          operations: scaleFormOperations(c.form?.operations, toMillimetres(1, spec.units)),
        };
        break;
      case "imported":
        raw = {
          type: "imported",
          format: c.source?.format,
          ...(get("thickness") !== undefined ? { thickness: L("thickness") } : {}),
        };
        break;
      case "bentRod":
        raw = {
          type: "bentRod",
          diameter: L("diameter"),
          leg1: L("leg1"),
          leg2: L("leg2"),
          bendRadius: L("bendRadius"),
        };
        break;
      case "taper":
        raw = {
          type: "taper",
          bottomLength: L("bottomLength"),
          bottomWidth: L("bottomWidth"),
          topLength: L("topLength"),
          topWidth: L("topWidth"),
          height: L("height"),
        };
        break;
      case "shaft":
        raw = {
          type: "shaft",
          steps: [1, 2, 3, 4]
            .filter((n) => get(`diameter${n}`) !== undefined || get(`length${n}`) !== undefined)
            .map((n) => ({ diameter: L(`diameter${n}`), length: L(`length${n}`) })),
        };
        break;
      case "tube":
        raw = {
          type: "tube",
          outerDiameter: L("outerDiameter"),
          innerDiameter: L("innerDiameter"),
          height: L("height"),
        };
        break;
      case "plate":
        raw = {
          type: "plate",
          length: L("length"),
          width: L("width"),
          thickness: L("thickness"),
          ...(get("cornerRadius") !== undefined ? { cornerRadius: L("cornerRadius") } : {}),
          ...(get("chamferSize") !== undefined ? { chamferSize: L("chamferSize") } : {}),
          mountingHoles: groupOrNone(["holeDiameter", "holeSpacingX", "holeSpacingY"], () => ({
            diameter: L("holeDiameter"),
            spacingX: L("holeSpacingX"),
            spacingY: L("holeSpacingY"),
          })),
        };
        break;
      case "enclosure":
        raw = {
          type: "enclosure",
          length: L("length"),
          width: L("width"),
          height: L("height"),
          wallThickness: L("wallThickness"),
          mountingHoles: groupOrNone(["holeDiameter", "holeSpacingX", "holeSpacingY"], () => ({
            diameter: L("holeDiameter"),
            spacingX: L("holeSpacingX"),
            spacingY: L("holeSpacingY"),
          })),
          ventilation: groupOrNone(["ventSlotCount", "ventSlotWidth", "ventSlotHeight"], () => ({
            slotCount: countValue(get("ventSlotCount")),
            slotWidth: L("ventSlotWidth"),
            slotHeight: L("ventSlotHeight"),
          })),
        };
        break;
    }
    const defined = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));

    const parsed = RECIPE_SCHEMAS[c.type as MechanicalComponentType].safeParse(defined);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const where = issue.path.length ? issue.path.join(".") : "";
        const msg =
          issue.code === "invalid_type" && /received undefined/.test(issue.message)
            ? `missing parameter "${where}"`
            : issue.message;
        issues.push({ path: `components.${i}${where ? "." + where : ""}`, message: msg });
      }
      return;
    }
    components.push({
      id: c.id,
      name: c.name ?? c.id,
      recipe: parsed.data,
      quantity: c.quantity,
      ...(c.placement
        ? {
            placement: {
              position: c.placement.position.map((v) => lengthMm(v, spec.units)) as [
                number,
                number,
                number,
              ],
              ...(c.placement.rotation ? { rotation: c.placement.rotation } : {}),
            },
          }
        : {}),
    });
  });

  if (spec.components.length === 0) {
    issues.push({ path: "components", message: "the specification has no component to build" });
  }
  if (spec.components.length > MAX_ASSEMBLY_COMPONENTS) {
    issues.push({
      path: "components",
      message: `at most ${MAX_ASSEMBLY_COMPONENTS} parts per assembly`,
    });
  }
  const ids = new Set(components.map((c) => c.id));
  spec.joints.forEach((j, i) => {
    if (!ids.has(j.a) || !ids.has(j.b) || j.a === j.b)
      issues.push({
        path: `joints.${i}`,
        message: `joint ${j.id} must join two different parts of this design`,
      });
  });
  const names = new Set<string>();
  for (const c of components) {
    const key = c.name
      .replace(/[^A-Za-z0-9 _-]/g, "")
      .trim()
      .toLowerCase();
    if (names.has(key))
      issues.push({
        path: "components",
        message: `two parts are named "${c.name}"; part names must differ`,
      });
    names.add(key);
  }
  return issues.length ? { ok: false, issues } : { ok: true, components };
}
