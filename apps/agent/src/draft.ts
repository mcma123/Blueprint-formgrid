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
  part: z
    .object({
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
      material: z
        .string()
        .nullable()
        .describe(
          "material the USER named (e.g. 'aluminium', 'PLA', 'ABS'), or null when they did not name one",
        ),
    })
    .nullable()
    .describe("the part to build; null unless kind is specification"),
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
  box: ["length", "width", "height"],
  cylinder: ["diameter", "height"],
  plate: ["length", "width", "thickness", "holeDiameter", "holeSpacingX", "holeSpacingY"],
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
  if (draft.kind !== "specification" || !draft.part) {
    return { ok: false, issues: ["the draft is not a specification"] };
  }
  const p = draft.part;
  const parameters: Record<string, unknown> = {};
  for (const key of PART_KEYS[p.type]) {
    const value = p[key as keyof typeof p];
    if (typeof value === "number") {
      parameters[key] = key === "ventSlotCount" ? { kind: "count", value } : value;
    }
  }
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
    name: p.name.slice(0, 200) || "Part",
    intent: draft.summary.slice(0, 4000),
    units: "mm",
    components: [
      {
        id: "part",
        type: p.type,
        name: p.name.slice(0, 120) || "Part",
        parameters,
        ...(p.material?.trim() ? { materialId: "m1" } : {}),
      },
    ],
    materials: p.material?.trim()
      ? [{ id: "m1", name: p.material.trim().slice(0, 120), source: "user" }]
      : [],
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
