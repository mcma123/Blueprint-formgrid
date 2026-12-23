import { describe, expect, it } from "vitest";
import {
  CURRENT_SCHEMA_VERSION,
  designSpecificationJsonSchema,
  hasBlockingQuestions,
  parseDesignSpecification,
} from "../src/index.js";

/** The example from the development prompt (§10), verbatim. */
const enclosureExample = {
  schemaVersion: "1.0",
  projectType: "mechanical",
  name: "Electronic Enclosure",
  units: "mm",
  parameters: { length: 120, width: 80, height: 40, wallThickness: 3 },
  components: [{ id: "housing", type: "enclosure" }],
  constraints: [{ type: "minimumThickness", value: 3 }],
  assumptions: [],
  requiredExports: ["native_design", "step", "gltf"],
};

function issuesOf(input: unknown): string[] {
  const r = parseDesignSpecification(input);
  if (r.ok) throw new Error("expected the spec to be rejected");
  return r.issues.map((i) => `${i.path}: ${i.message}`);
}

describe("design specification: valid input", () => {
  it("accepts the §10 enclosure example and fills defaults", () => {
    const r = parseDesignSpecification(enclosureExample);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(r.spec.coordinateSystem).toEqual({ handedness: "right", upAxis: "Z" });
    expect(r.spec.components[0]?.quantity).toBe(1);
    expect(r.spec.requirements).toEqual([]);
    expect(r.spec.unresolvedQuestions).toEqual([]);
  });

  it("accepts typed parameters (angle, count, offset)", () => {
    const r = parseDesignSpecification({
      ...enclosureExample,
      parameters: {
        ...enclosureExample.parameters,
        draft: { kind: "angle", value: 2 },
        holes: { kind: "count", value: 4 },
        lipOffset: { kind: "offset", value: -1.5 },
      },
    });
    expect(r.ok).toBe(true);
  });

  it("keeps user requirements and agent assumptions in separate lists", () => {
    const r = parseDesignSpecification({
      ...enclosureExample,
      requirements: [
        { id: "r1", text: "Fits a Raspberry Pi 4", kind: "functional", source: "user" },
      ],
      assumptions: [
        { id: "a1", text: "M3 mounting screws", source: "agent", affects: ["housing"] },
      ],
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.spec.requirements.map((x) => x.source)).toEqual(["user"]);
    expect(r.spec.assumptions.map((x) => x.source)).toEqual(["agent"]);
  });
});

describe("design specification: rejected input", () => {
  it("rejects a missing or unknown schema version", () => {
    const { schemaVersion: _drop, ...noVersion } = enclosureExample;
    expect(issuesOf(noVersion).join()).toContain("schemaVersion");
    expect(issuesOf({ ...enclosureExample, schemaVersion: "2.0" }).join()).toContain(
      "schemaVersion",
    );
  });

  it("rejects negative, zero and non-finite dimensions", () => {
    for (const bad of [-5, 0, Number.NaN, Number.POSITIVE_INFINITY]) {
      const issues = issuesOf({
        ...enclosureExample,
        parameters: { ...enclosureExample.parameters, length: bad },
      });
      expect(issues.some((i) => i.startsWith("parameters.length"))).toBe(true);
    }
  });

  it("rejects an unknown unit", () => {
    expect(issuesOf({ ...enclosureExample, units: "furlong" }).join()).toContain("units");
  });

  it("rejects a requirement that claims to come from the agent", () => {
    const issues = issuesOf({
      ...enclosureExample,
      requirements: [{ id: "r1", text: "x", kind: "other", source: "agent" }],
    });
    expect(issues.join()).toContain("requirements.0.source");
  });

  it("detects a constraint contradicted by its parameter", () => {
    const issues = issuesOf({
      ...enclosureExample,
      parameters: { ...enclosureExample.parameters, wallThickness: 2 },
      constraints: [{ type: "minimumThickness", value: 3, parameter: "wallThickness" }],
    });
    expect(issues.join()).toContain('"wallThickness" = 2 violates minimumThickness 3');
  });

  it("detects a constraint naming an unknown parameter", () => {
    const issues = issuesOf({
      ...enclosureExample,
      constraints: [{ type: "maximumDimension", parameter: "depth", value: 10 }],
    });
    expect(issues.join()).toContain('unknown parameter "depth"');
  });

  it("rejects duplicate component ids and dangling relationships", () => {
    const issues = issuesOf({
      ...enclosureExample,
      components: [
        { id: "housing", type: "enclosure" },
        { id: "housing", type: "lid" },
      ],
      relationships: [{ type: "attachedTo", source: "lid", target: "housing" }],
    });
    expect(issues.join()).toContain('duplicate id "housing"');
    expect(issues.join()).toContain('unknown component "lid"');
  });

  it("rejects an unknown material reference", () => {
    const issues = issuesOf({
      ...enclosureExample,
      components: [{ id: "housing", type: "enclosure", materialId: "abs" }],
    });
    expect(issues.join()).toContain('unknown material "abs"');
  });

  it("rejects architectural specs in imperial units", () => {
    const issues = issuesOf({ ...enclosureExample, projectType: "architectural", units: "ft" });
    expect(issues.join()).toContain("metres or millimetres");
  });

  it("never throws on garbage input", () => {
    for (const junk of [null, undefined, 42, "spec", [], { schemaVersion: "1.0" }]) {
      expect(parseDesignSpecification(junk).ok).toBe(false);
    }
  });
});

describe("helpers", () => {
  it("reports blocking questions", () => {
    const r = parseDesignSpecification({
      ...enclosureExample,
      unresolvedQuestions: [{ id: "q1", question: "Which board model?", blocking: true }],
    });
    expect(r.ok && hasBlockingQuestions(r.spec)).toBe(true);
  });

  it("produces a JSON Schema for structured LLM output", () => {
    const schema = designSpecificationJsonSchema();
    expect(schema.type).toBe("object");
    const props = schema.properties as Record<string, unknown>;
    expect(Object.keys(props)).toEqual(
      expect.arrayContaining(["schemaVersion", "projectType", "units", "parameters"]),
    );
  });
});
