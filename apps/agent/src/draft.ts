import { z } from "zod";
import {
  CURRENT_SCHEMA_VERSION,
  MECHANICAL_COMPONENT_TYPES,
  parseDesignSpecification,
  resolveMechanicalComponents,
  type DesignSpecification,
} from "@formgrid/design-schema";

/**
 * What the LLM is allowed to produce: a SMALL structured draft, not engine commands and not
 * the full specification. Code turns it into a specification and validates it (§10, §12).
 */
const num = z.number().nullable();

const partSchema = z.object({
  type: z.enum(MECHANICAL_COMPONENT_TYPES),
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
  cornerRadius: num.describe(
    "mm, box or plate only: round the four vertical edges; null for sharp corners",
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
      "specification: enough information to build; clarification: a critical dimension or choice is missing or contradictory; unsupported: the request is outside the supported part types",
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
  box: ["length", "width", "height", "cornerRadius"],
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
  const paramsOf = (p: z.infer<typeof partSchema>) => {
    const parameters: Record<string, unknown> = {};
    for (const key of PART_KEYS[p.type]) {
      const value = p[key as keyof typeof p];
      if (typeof value === "number")
        parameters[key] = key === "ventSlotCount" ? { kind: "count", value } : value;
    }
    return parameters;
  };
  const parts = isAssembly
    ? draft.assembly!
    : [{ ...draft.part!, x: 0, y: 0, z: 0, rotationAxis: null, rotationDeg: 0, quantity: 1 }];
  const materialNames = [
    ...new Set(parts.map((x) => x.material?.trim()).filter((m): m is string => Boolean(m))),
  ];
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
      type: x.type,
      name: x.name.slice(0, 120) || `Part ${i + 1}`,
      parameters: paramsOf(x),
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
