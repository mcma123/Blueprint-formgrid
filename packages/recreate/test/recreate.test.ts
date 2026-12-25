import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expectedBuildingAreas, parseBuildingSpecification } from "@formgrid/design-schema";
import {
  comparePartSpecs,
  compareSpecs,
  extractedPartSchema,
  partToDesignSpec,
  detectScale,
  extractedPlanSchema,
  planToBuildingSpec,
  recreationAccuracy,
  roomTypeOf,
} from "../src/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const fx = (f: string) => JSON.parse(readFileSync(join(here, "..", "fixtures", f), "utf8"));
const spec = (f: string) => {
  const r = parseBuildingSpecification(
    JSON.parse(
      readFileSync(join(here, "..", "..", "design-schema", "fixtures", "buildings", f), "utf8"),
    ),
  );
  if (!r.ok) throw new Error(r.issues.join("; "));
  return r.spec;
};

describe("Train mode recreation (7.1.4, 7.2.1, 7.2.4)", () => {
  for (const name of ["single-room", "single-storey-openings", "three-bedroom-house"])
    for (const kind of ["dxf", "svg"]) {
      it(`${name}.${kind}: recreated rooms match the drawing's room areas exactly`, () => {
        const plan = extractedPlanSchema.parse(fx(`${name}.${kind}.plan.json`));
        const scale = detectScale(plan);
        if ("error" in scale) throw new Error(scale.error);
        expect(scale.method).toBe(kind === "dxf" ? "units" : "dimension");
        expect(scale.needsConfirmation).toBe(kind !== "dxf");
        const r = planToBuildingSpec(plan, scale.metresPerUnit, { name });
        expect(r.issues).toEqual([]);
        expect(r.ok).toBe(true);
        const acc = recreationAccuracy(plan, scale.metresPerUnit, r);
        expect(acc.roomsRecreated).toBe(acc.roomsSource);
        expect(acc.maxAreaErrorPct).toBeLessThan(kind === "dxf" ? 1e-6 : 0.5);
        expect(acc.withinTolerance).toBe(true);
        expect(acc.openingsRecreated).toBe(acc.openingsSource);
        if (acc.openingsSource)
          expect(acc.maxOpeningPositionErrorM!).toBeLessThan(kind === "dxf" ? 1e-6 : 0.03);
        // Against the original specification the drawing was made from (ground truth).
        const truth = spec(`${name}.json`);
        const cmp = compareSpecs(r.spec!, truth);
        expect(cmp.roomsMatched).toBe(cmp.roomsExpected);
        expect(cmp.openingsMatched).toBe(cmp.openingsExpected);
        expect(cmp.score).toBe(1);
        if (kind === "dxf") {
          expect(
            (r.walls.exteriorMeasured && r.walls.interiorMeasured) || name === "single-room",
          ).toBe(true);
          const t = expectedBuildingAreas(truth)
            .rooms.map((x) => x.netM2)
            .sort();
          const g = expectedBuildingAreas(r.spec!)
            .rooms.map((x) => x.netM2)
            .sort();
          g.forEach((v, i) => expect(v).toBeCloseTo(t[i]!, 9));
        }
      });
    }

  for (const name of ["single-storey-openings", "three-bedroom-house"])
    it(`${name}.pdf: the title-block scale is found and the rooms match exactly`, () => {
      const plan = extractedPlanSchema.parse(fx(`${name}.pdf.plan.json`));
      const scale = detectScale(plan);
      if ("error" in scale) throw new Error(scale.error);
      expect(scale.method).toBe("title_block");
      expect(scale.evidence).toMatch(/SCALE 1:100/);
      expect(scale.needsConfirmation).toBe(true);
      const r = planToBuildingSpec(plan, scale.metresPerUnit, { name });
      expect(r.ok).toBe(true);
      const cmp = compareSpecs(r.spec!, spec(`${name}.json`));
      expect(cmp.roomsMatched).toBe(cmp.roomsExpected);
      expect(cmp.maxAreaErrorPct).toBeLessThan(0.1);
      expect(cmp.openingsMatched).toBe(cmp.openingsExpected);
    });

  it("lists every assumption it makes", () => {
    const plan = extractedPlanSchema.parse(fx("single-storey-openings.dxf.plan.json"));
    const r = planToBuildingSpec(plan, 0.001, { name: "x" });
    expect(r.assumptions.join(" | ")).toMatch(/storey height 2\.7 m.*doors 2100 mm.*flat roof/);
    expect(r.spec!.assumptions.length).toBe(r.assumptions.length);
  });

  it("refuses inconsistent dimension strings instead of guessing a scale", () => {
    const plan = extractedPlanSchema.parse(fx("single-room.svg.plan.json"));
    plan.dimensions = [
      { text: "4000", valueM: 4, lengthUnits: 100, confidence: 1 },
      { text: "4000", valueM: 4, lengthUnits: 200, confidence: 1 },
    ];
    expect("error" in detectScale(plan)).toBe(true);
    plan.dimensions = [];
    expect(detectScale(plan)).toMatchObject({ error: expect.stringMatching(/by hand/) });
  });

  it("infers room types from labels", () => {
    expect(roomTypeOf("Master Bedroom")).toBe("bedroom");
    expect(roomTypeOf("En-suite")).toBe("bathroom");
    expect(roomTypeOf("Lounge")).toBe("living");
    expect(roomTypeOf("Room 7")).toBe("other");
  });

  it("detects a wrongly scaled recreation", () => {
    const plan = extractedPlanSchema.parse(fx("single-storey-openings.dxf.plan.json"));
    const r = planToBuildingSpec(plan, 0.0011, { name: "x" });
    const acc = recreationAccuracy(plan, 0.001, r);
    expect(acc.withinTolerance).toBe(false);
  });
});

describe("Train mode part drawings (7.2.5)", () => {
  for (const name of ["plate", "box", "cylinder", "tube", "shaft"])
    it(`${name}: the engine drawing becomes the same part specification`, () => {
      const part = extractedPartSchema.parse(fx(`parts/${name}.part.json`));
      const r = partToDesignSpec(part, part.scale!.paperPerMm, name);
      expect(r.issues).toEqual([]);
      expect(r.ok).toBe(true);
      const truth = fx(`parts/${name}.spec.json`);
      const cmp = comparePartSpecs(r.spec!, truth);
      expect(cmp.sameType).toBe(true);
      expect(cmp.matched).toBe(cmp.expected);
      expect(cmp.score).toBe(1);
    });

  it("refuses a shape it cannot recreate instead of guessing", () => {
    const part = extractedPartSchema.parse({ ...fx("parts/plate.part.json"), shape: null });
    const r = partToDesignSpec(part, 1.5, "x");
    expect(r.ok).toBe(false);
    expect(r.issues.join(" ")).toMatch(/not one FORMGRID can recreate/);
  });
});
