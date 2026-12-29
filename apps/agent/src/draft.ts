import { z } from "zod";
import {
  CURRENT_SCHEMA_VERSION,
  MECHANICAL_COMPONENT_TYPES,
  parseDesignSpecification,
  resolveMechanicalComponents,
  type DesignSpecification,
} from "@formgrid/design-schema";

/** Types the agent may draft: everything but "imported", which only comes from an attachment. */
const AGENT_PART_TYPES = MECHANICAL_COMPONENT_TYPES.filter(
  (t): t is Exclude<(typeof MECHANICAL_COMPONENT_TYPES)[number], "imported"> => t !== "imported",
) as [
  Exclude<(typeof MECHANICAL_COMPONENT_TYPES)[number], "imported">,
  ...Exclude<(typeof MECHANICAL_COMPONENT_TYPES)[number], "imported">[],
];

/**
 * What the LLM is allowed to produce: a SMALL structured draft, not engine commands and not
 * the full specification. Code turns it into a specification and validates it (§10, §12).
 */
const num = z.number().nullable();

const partSchema = z.object({
  type: z.enum(AGENT_PART_TYPES),
  name: z.string().describe("short human name, e.g. 'Raspberry Pi 4 enclosure'"),
  length: num.describe("mm, along X"),
  width: num.describe("mm, along Y"),
  height: num.describe("mm, along Z (box, enclosure, cylinder)"),
  thickness: num.describe("mm, plate only"),
  diameter: num.describe("mm, cylinder only"),
  wallThickness: num.describe("mm, enclosure only"),
  holeDiameter: num.describe("mm clearance diameter of the 4 mounting holes, or null for none"),
  holeSpacingX: num.describe("mm centre-to-centre along X of the 4-hole pattern, or null"),
  holeSpacingY: num.describe("mm centre-to-centre along Y of the 4-hole pattern, or null"),
  ventSlotCount: num.describe(
    "enclosure only: slots per long side wall, or null for no ventilation",
  ),
  ventSlotWidth: num.describe("mm slot width along X, or null"),
  ventSlotHeight: num.describe("mm slot height along Z, or null"),
  leg1: num.describe("mm, bentRod only: the first straight leg, along Z"),
  leg2: num.describe("mm, bentRod only: the second leg, along X"),
  bendRadius: num.describe(
    "mm, bentRod only: centre-line radius of the bend (at least half the diameter)",
  ),
  bottomLength: num.describe("mm, taper only: bottom rectangle along X"),
  bottomWidth: num.describe("mm, taper only"),
  topLength: num.describe("mm, taper only: top rectangle along X"),
  topWidth: num.describe("mm, taper only"),
  diameter1: num.describe("mm, shaft only: first step from the bottom"),
  length1: num.describe("mm, shaft only"),
  diameter2: num.describe("mm, shaft only: second step, or null"),
  length2: num.describe("mm, shaft only, or null"),
  diameter3: num.describe("mm, shaft only, or null"),
  length3: num.describe("mm, shaft only, or null"),
  outerDiameter: num.describe("mm, tube only"),
  innerDiameter: num.describe("mm, tube only: the bore, smaller than outerDiameter"),
  chamferSize: num.describe(
    "mm, box or plate only: bevel the four vertical edges (not with cornerRadius); null for none",
  ),
  cornerRadius: num.describe(
    "mm, box or plate only: round the four vertical edges; null for sharp corners",
  ),
  formJson: z
    .string()
    .nullable()
    .describe(
      'type "form" only: the free-form part as JSON text {"operations":[...]} in mm, as the instructions describe; null for every other type',
    ),
  material: z
    .string()
    .nullable()
    .describe(
      "material the USER named (e.g. 'aluminium', 'PLA', 'ABS'), or null when they did not name one",
    ),
});

export const designDraftSchema = z.object({
  kind: z
    .enum(["specification", "clarification", "unsupported"])
    .describe(
      "specification: enough information to build; clarification: a critical dimension or choice is missing or contradictory; unsupported: nothing a solid part can express (use type form for any shape the fixed types do not cover)",
    ),
  summary: z
    .string()
    .describe("2-4 sentences for the user: what you will build or what you need, in plain words"),
  questions: z
    .array(z.string())
    .describe("clarification only: at most 3 concise questions; otherwise []"),
  part: partSchema
    .nullable()
    .describe(
      "the part to build (single-part designs); null for an assembly or unless kind is specification",
    ),
  assemblyName: z
    .string()
    .nullable()
    .describe("assemblies only: a short name for the whole assembly, else null"),
  assembly: z
    .array(
      partSchema.extend({
        x: z.number().describe("mm: where the part's origin goes"),
        y: z.number().describe("mm"),
        z: z.number().describe("mm"),
        rotationAxis: z
          .enum(["X", "Y", "Z"])
          .nullable()
          .describe("quarter turn about this axis (before the move), or null"),
        rotationDeg: z.number().int().describe("0, 90, 180 or 270"),
        quantity: z
          .number()
          .int()
          .min(1)
          .describe("how many of this part the BOM lists (one is placed)"),
      }),
    )
    .nullable()
    .describe("assemblies only: 2 to 12 parts with placements; null for a single part"),
  joints: z
    .array(
      z.object({
        type: z.enum(["rigid", "revolute", "slider", "cylindrical", "planar", "ball"]),
        a: z.string().describe("name of the fixed part"),
        b: z.string().describe("name of the part that moves"),
        x: z.number(),
        y: z.number(),
        z: z.number(),
        axis: z.enum(["X", "Y", "Z"]).describe("rotation or sliding axis"),
      }),
    )
    .nullable()
    .describe(
      "assemblies only: joints between parts (by part name), made where the parts are; null for none",
    ),
  requirements: z
    .array(
      z.object({
        text: z.string(),
        kind: z.enum(["functional", "dimensional", "material", "export", "other"]),
      }),
    )
    .describe("ONLY what the user actually asked for, paraphrased faithfully"),
  assumptions: z
    .array(z.string())
    .describe("every value or choice YOU decided that the user did not state"),
});
export type DesignDraft = z.infer<typeof designDraftSchema>;

const PART_KEYS = {
  form: [],
  box: ["length", "width", "height", "cornerRadius", "chamferSize"],
  tube: ["outerDiameter", "innerDiameter", "height"],
  shaft: ["diameter1", "length1", "diameter2", "length2", "diameter3", "length3"],
  taper: ["bottomLength", "bottomWidth", "topLength", "topWidth", "height"],
  bentRod: ["diameter", "leg1", "leg2", "bendRadius"],
  cylinder: ["diameter", "height"],
  plate: [
    "length",
    "width",
    "thickness",
    "holeDiameter",
    "holeSpacingX",
    "holeSpacingY",
    "cornerRadius",
  ],
  enclosure: [
    "length",
    "width",
    "height",
    "wallThickness",
    "holeDiameter",
    "holeSpacingX",
    "holeSpacingY",
    "ventSlotCount",
    "ventSlotWidth",
    "ventSlotHeight",
  ],
} as const;

export type DraftCheck = { ok: true; spec: DesignSpecification } | { ok: false; issues: string[] };

/** Draft → validated specification. Requirements are tagged source "user", assumptions "agent". */
export function draftToSpecification(draft: DesignDraft, projectType: string): DraftCheck {
  // One placed part is just a part.
  if (!draft.part && draft.assembly?.length === 1) {
    const {
      x: _x,
      y: _y,
      z: _z,
      rotationAxis: _r,
      rotationDeg: _d,
      quantity: _q,
      ...only
    } = draft.assembly[0]!;
    draft = { ...draft, part: only, assembly: null };
  }
  const isAssembly = (draft.assembly?.length ?? 0) >= 2;
  if (draft.kind !== "specification")
    return { ok: false, issues: ["the draft is not a specification"] };
  if (!draft.part && !isAssembly)
    return {
      ok: false,
      issues: [
        'a specification needs either "part" (one part) or "assembly" with 2 to 12 placed parts; both were empty',
      ],
    };
  // A one-step "shaft" is a plain cylinder: kept as one so it can be modified in place.
  const plainShaft = (p: z.infer<typeof partSchema>) =>
    p.type === "shaft" &&
    typeof p.diameter1 === "number" &&
    typeof p.length1 === "number" &&
    p.diameter2 == null &&
    p.length2 == null;
  const typeOf = (p: z.infer<typeof partSchema>) => (plainShaft(p) ? "cylinder" : p.type);
  const paramsOf = (p: z.infer<typeof partSchema>) => {
    if (plainShaft(p)) return { diameter: p.diameter1, height: p.length1 };
    const parameters: Record<string, unknown> = {};
    for (const key of PART_KEYS[p.type]) {
      const value = p[key as keyof typeof p];
      if (typeof value === "number")
        parameters[key] = key === "ventSlotCount" ? { kind: "count", value } : value;
    }
    return parameters;
  };
  // Free-form parts carry their operations as JSON text: parse it here, report what is wrong.
  const formOf = (
    x: z.infer<typeof partSchema>,
  ): { operations: unknown[] } | string | undefined => {
    if (x.type !== "form") return undefined;
    if (!x.formJson?.trim()) return `part "${x.name}": type form needs formJson`;
    try {
      const v = JSON.parse(x.formJson) as unknown;
      const ops = Array.isArray(v) ? v : (v as { operations?: unknown })?.operations;
      return Array.isArray(ops)
        ? { operations: ops }
        : `part "${x.name}": formJson must hold {"operations": [...]}`;
    } catch (e) {
      return `part "${x.name}": formJson is not valid JSON: ${(e as Error).message.slice(0, 200)}`;
    }
  };
  const parts = isAssembly
    ? draft.assembly!
    : [{ ...draft.part!, x: 0, y: 0, z: 0, rotationAxis: null, rotationDeg: 0, quantity: 1 }];
  const materialNames = [
    ...new Set(parts.map((x) => x.material?.trim()).filter((m): m is string => Boolean(m))),
  ];
  const formIssues = parts.map(formOf).filter((f): f is string => typeof f === "string");
  if (formIssues.length) return { ok: false, issues: formIssues };
  const p = draft.part ?? parts[0]!;
  const parsed = parseDesignSpecification({
    schemaVersion: CURRENT_SCHEMA_VERSION,
    projectType: [
      "mechanical",
      "electronics_enclosure",
      "product",
      "robotics",
      "industrial_machinery",
    ].includes(projectType)
      ? projectType
      : "mechanical",
    name: (isAssembly ? (draft.assemblyName ?? "Assembly") : p.name).slice(0, 200) || "Part",
    intent: draft.summary.slice(0, 4000),
    units: "mm",
    components: parts.map((x, i) => ({
      id: isAssembly ? `p${i + 1}` : "part",
      type: typeOf(x),
      name: x.name.slice(0, 120) || `Part ${i + 1}`,
      parameters: paramsOf(x),
      ...(x.type === "form" ? { form: formOf(x) as { operations: unknown[] } } : {}),
      quantity: x.quantity,
      ...(x.material?.trim()
        ? { materialId: `m${materialNames.indexOf(x.material.trim()) + 1}` }
        : {}),
      ...(isAssembly
        ? {
            placement: {
              position: [x.x, x.y, x.z],
              ...(x.rotationAxis && x.rotationDeg % 360 !== 0
                ? {
                    rotation: {
                      axis: x.rotationAxis,
                      angleDeg: ((x.rotationDeg % 360) + 360) % 360,
                    },
                  }
                : {}),
            },
          }
        : {}),
    })),
    joints: isAssembly
      ? (draft.joints ?? []).flatMap((j, i) => {
          const a = parts.findIndex((x) => x.name === j.a);
          const b = parts.findIndex((x) => x.name === j.b);
          return a >= 0 && b >= 0
            ? [
                {
                  id: `j${i + 1}`,
                  type: j.type,
                  a: `p${a + 1}`,
                  b: `p${b + 1}`,
                  origin: [j.x, j.y, j.z],
                  axis: j.axis,
                },
              ]
            : [];
        })
      : [],
    materials: materialNames.map((name, i) => ({
      id: `m${i + 1}`,
      name: name.slice(0, 120),
      source: "user",
    })),
    requirements: draft.requirements.slice(0, 30).map((r, i) => ({
      id: `r${i + 1}`,
      text: r.text.slice(0, 2000),
      kind: r.kind,
      source: "user",
    })),
    assumptions: draft.assumptions
      .slice(0, 30)
      .map((text, i) => ({ id: `a${i + 1}`, text: text.slice(0, 2000), source: "agent" })),
    validationRequirements: [
      { check: "dimensionsMatchSpec", toleranceMm: 0.001 },
      { check: "closedSolid" },
    ],
    requiredExports: ["native_design", "step", "glb"],
  });
  if (!parsed.ok) return { ok: false, issues: parsed.issues.map((i) => `${i.path}: ${i.message}`) };
  const resolved = resolveMechanicalComponents(parsed.spec);
  if (!resolved.ok)
    return { ok: false, issues: resolved.issues.map((i) => `${i.path}: ${i.message}`) };
  return { ok: true, spec: parsed.spec };
}
