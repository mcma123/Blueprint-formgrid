import { z } from "zod";
import { angleUnitSchema, lengthUnitSchema } from "./units.js";

/**
 * Universal design specification (§10): the intermediate representation between the
 * LLM and the geometry engines. It is an internal FORMGRID schema, NOT a SolidCraft or
 * IFC format; adapters translate it into verified engine operations.
 */

export const CURRENT_SCHEMA_VERSION = "1.0" as const;

export const PROJECT_TYPES = [
  "mechanical",
  "architectural",
  "product",
  "electronics_enclosure",
  "robotics",
  "industrial_machinery",
  "structural_concept",
] as const;
export const projectTypeSchema = z.enum(PROJECT_TYPES);

/** Formats a user may ask for. Whether an engine can produce one is decided by file-export, not here. */
export const EXPORT_FORMATS = [
  "native_design",
  "step",
  "iges",
  "stl",
  "obj",
  "gltf",
  "glb",
  "3mf",
  "dxf",
  "svg",
  "pdf",
  "ifc",
  "csv",
  "json",
] as const;
export const exportFormatSchema = z.enum(EXPORT_FORMATS);

const idSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z][A-Za-z0-9_-]*$/, "ids start with a letter and use letters, digits, _ or -");

const finite = z.number().refine(Number.isFinite, "must be a finite number");

/**
 * A parameter. A bare number is a length in the spec's `units` and must be > 0
 * (negative or zero dimensions are rejected, §13). The object form states its kind.
 */
export const parameterSchema = z.union([
  finite.refine((n) => n > 0, "a dimension must be greater than zero"),
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("length"),
      value: finite.refine((n) => n > 0, "a length must be greater than zero"),
      unit: lengthUnitSchema.optional(),
      min: finite.optional(),
      max: finite.optional(),
      description: z.string().max(500).optional(),
    }),
    z.object({
      kind: z.literal("offset"),
      value: finite,
      unit: lengthUnitSchema.optional(),
      description: z.string().max(500).optional(),
    }),
    z.object({
      kind: z.literal("angle"),
      value: finite,
      unit: angleUnitSchema.default("deg"),
      description: z.string().max(500).optional(),
    }),
    z.object({
      kind: z.literal("count"),
      value: z.number().int().nonnegative(),
      description: z.string().max(500).optional(),
    }),
    z.object({
      kind: z.literal("scalar"),
      value: finite,
      description: z.string().max(500).optional(),
    }),
  ]),
]);
export type Parameter = z.infer<typeof parameterSchema>;

export const constraintSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("minimumThickness"),
    value: finite.positive(),
    parameter: z.string().optional(),
  }),
  z.object({
    type: z.literal("maximumThickness"),
    value: finite.positive(),
    parameter: z.string().optional(),
  }),
  z.object({
    type: z.literal("minimumDimension"),
    parameter: z.string(),
    value: finite.positive(),
  }),
  z.object({
    type: z.literal("maximumDimension"),
    parameter: z.string(),
    value: finite.positive(),
  }),
  z.object({
    type: z.literal("boundingBox"),
    maxLength: finite.positive(),
    maxWidth: finite.positive(),
    maxHeight: finite.positive(),
  }),
  z.object({
    type: z.literal("clearance"),
    between: z.tuple([idSchema, idSchema]),
    minimum: finite.nonnegative(),
  }),
]);
export type Constraint = z.infer<typeof constraintSchema>;

export const materialSchema = z.object({
  id: idSchema,
  name: z.string().min(1).max(120),
  /** g/cm³ when known; omitted rather than guessed. */
  densityGPerCm3: finite.positive().optional(),
  source: z.enum(["user", "agent", "library"]),
});

export const componentSchema = z.object({
  id: idSchema,
  type: z.string().min(1).max(80),
  name: z.string().max(120).optional(),
  materialId: idSchema.optional(),
  parameters: z.record(z.string(), parameterSchema).default({}),
  /**
   * Imported parts (Phase 4, 4.9.1): the project attachment the geometry comes from. The backend
   * checks it is a ready attachment of the same project before any build.
   */
  source: z
    .object({
      format: z.enum(["step", "iges", "stl", "obj", "dxf"]),
      artifactId: z.string().min(1).max(64),
      storageKey: z.string().min(1).max(512),
      fileName: z.string().min(1).max(200),
    })
    .optional(),
  /**
   * Free-form parts (Phase 9, type "form"): the authored operations, in the spec's units;
   * checked by the resolver (form-part.ts).
   */
  form: z.object({ operations: z.array(z.unknown()).min(1).max(60) }).optional(),
  quantity: z.number().int().positive().default(1),
  /**
   * Where the part sits in an assembly (Phase 4), in the spec's units: its local origin is moved
   * to `position` after an optional quarter-turn rotation about a principal axis.
   */
  placement: z
    .object({
      position: z.tuple([finite, finite, finite]).default([0, 0, 0]),
      rotation: z
        .object({
          axis: z.enum(["X", "Y", "Z"]),
          angleDeg: z.union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)]),
        })
        .optional(),
    })
    .optional(),
});

export const relationshipSchema = z.object({
  type: z.enum(["contains", "attachedTo", "connectsTo", "mountedOn", "adjacentTo", "partOf"]),
  source: idSchema,
  target: idSchema,
});

export const coordinateSystemSchema = z
  .object({
    handedness: z.literal("right").default("right"),
    /** SolidCraft and IFC are Z-up; viewers convert at render time (ADR-006). */
    upAxis: z.enum(["Z", "Y"]).default("Z"),
  })
  .default({ handedness: "right", upAxis: "Z" });

/** What the USER asked for. Kept apart from agent assumptions (§10). */
export const requirementSchema = z.object({
  id: idSchema,
  text: z.string().min(1).max(2000),
  kind: z.enum(["functional", "dimensional", "material", "regulatory", "export", "other"]),
  source: z.literal("user"),
});

/** What the AGENT or system inferred. Always visible to the user, never mixed into requirements. */
export const assumptionSchema = z.object({
  id: idSchema,
  text: z.string().min(1).max(2000),
  source: z.enum(["agent", "system"]),
  affects: z.array(z.string()).default([]),
});

export const unresolvedQuestionSchema = z.object({
  id: idSchema,
  question: z.string().min(1).max(1000),
  /** A blocking question stops geometry execution until answered (§12 step 6). */
  blocking: z.boolean(),
});

export const validationRequirementSchema = z.object({
  check: z.enum([
    "dimensionsMatchSpec",
    "closedSolid",
    "noSelfIntersection",
    "noComponentOverlap",
    "minimumWallThickness",
    "withinBoundingBox",
    "openingsInsideHostWalls",
    "noOverlappingRooms",
    "exportSucceeds",
  ]),
  toleranceMm: finite.nonnegative().optional(),
});

const baseSpecSchema = z.object({
  schemaVersion: z.literal(CURRENT_SCHEMA_VERSION),
  projectType: projectTypeSchema,
  name: z.string().min(1).max(200),
  intent: z.string().max(4000).optional(),
  units: lengthUnitSchema,
  coordinateSystem: coordinateSystemSchema,
  parameters: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), parameterSchema).default({}),
  components: z.array(componentSchema).default([]),
  relationships: z.array(relationshipSchema).default([]),
  /** Assembly joints (Phase 4): made where the parts already are (engine joint.as_built). */
  joints: z
    .array(
      z.object({
        id: idSchema,
        type: z.enum(["rigid", "revolute", "slider", "cylindrical", "planar", "ball"]),
        a: idSchema,
        b: idSchema,
        origin: z.tuple([finite, finite, finite]),
        axis: z.enum(["X", "Y", "Z"]).default("Z"),
      }),
    )
    .max(24)
    .default([]),
  constraints: z.array(constraintSchema).default([]),
  materials: z.array(materialSchema).default([]),
  requirements: z.array(requirementSchema).default([]),
  assumptions: z.array(assumptionSchema).default([]),
  unresolvedQuestions: z.array(unresolvedQuestionSchema).default([]),
  validationRequirements: z.array(validationRequirementSchema).default([]),
  requiredExports: z.array(exportFormatSchema).default([]),
});

function numericValue(p: Parameter | undefined): number | undefined {
  if (p === undefined) return undefined;
  return typeof p === "number" ? p : p.value;
}

function findDuplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/** Cross-field checks that a plain shape schema cannot express. Deterministic, no LLM involved. */
export const designSpecificationSchema = baseSpecSchema.superRefine((spec, ctx) => {
  for (const [key, list] of [
    ["components", spec.components.map((c) => c.id)],
    ["materials", spec.materials.map((m) => m.id)],
    ["requirements", spec.requirements.map((r) => r.id)],
    ["assumptions", spec.assumptions.map((a) => a.id)],
  ] as const) {
    for (const id of findDuplicates(list)) {
      ctx.addIssue({ code: "custom", path: [key], message: `duplicate id "${id}"` });
    }
  }

  const componentIds = new Set(spec.components.map((c) => c.id));
  spec.relationships.forEach((r, i) => {
    for (const end of ["source", "target"] as const) {
      if (!componentIds.has(r[end])) {
        ctx.addIssue({
          code: "custom",
          path: ["relationships", i, end],
          message: `unknown component "${r[end]}"`,
        });
      }
    }
  });

  const materialIds = new Set(spec.materials.map((m) => m.id));
  spec.components.forEach((c, i) => {
    if (c.materialId !== undefined && !materialIds.has(c.materialId)) {
      ctx.addIssue({
        code: "custom",
        path: ["components", i, "materialId"],
        message: `unknown material "${c.materialId}"`,
      });
    }
  });

  // Contradictions between constraints and the parameters they name (§11.2).
  spec.constraints.forEach((c, i) => {
    if (!("parameter" in c) || c.parameter === undefined) return;
    const raw = spec.parameters[c.parameter];
    if (raw === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["constraints", i, "parameter"],
        message: `constraint names unknown parameter "${c.parameter}"`,
      });
      return;
    }
    const value = numericValue(raw);
    if (value === undefined) return;
    const violated =
      ((c.type === "minimumThickness" || c.type === "minimumDimension") && value < c.value) ||
      ((c.type === "maximumThickness" || c.type === "maximumDimension") && value > c.value);
    if (violated) {
      ctx.addIssue({
        code: "custom",
        path: ["constraints", i],
        message: `parameter "${c.parameter}" = ${value} violates ${c.type} ${c.value}`,
      });
    }
  });

  if (spec.projectType === "architectural" && spec.units !== "m" && spec.units !== "mm") {
    ctx.addIssue({
      code: "custom",
      path: ["units"],
      message: "architectural specifications use metres or millimetres (ADR-006)",
    });
  }
});

export type DesignSpecificationInput = z.input<typeof designSpecificationSchema>;
export type DesignSpecification = z.output<typeof designSpecificationSchema>;

export type SpecIssue = { path: string; message: string };
export type ParseResult =
  { ok: true; spec: DesignSpecification } | { ok: false; issues: SpecIssue[] };

/** Validate untrusted input (LLM output, API body) into a specification. Never throws. */
export function parseDesignSpecification(input: unknown): ParseResult {
  const result = designSpecificationSchema.safeParse(input);
  if (result.success) return { ok: true, spec: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((i) => ({
      path: i.path.map(String).join("."),
      message: i.message,
    })),
  };
}

/** True when geometry must not run yet because a blocking question is open (§12 step 6). */
export function hasBlockingQuestions(spec: DesignSpecification): boolean {
  return spec.unresolvedQuestions.some((q) => q.blocking);
}

/** JSON Schema for LLM structured output and API docs (shape only; cross-field checks run in parse). */
export function designSpecificationJsonSchema(): Record<string, unknown> {
  return z.toJSONSchema(baseSpecSchema, { io: "input", unrepresentable: "any" }) as Record<
    string,
    unknown
  >;
}
