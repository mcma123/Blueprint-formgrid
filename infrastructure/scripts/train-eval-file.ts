/**
 * One recreation from an ingest result, compared with the drawing and (optionally) the true
 * specification. Usage: tsx infrastructure/scripts/train-eval-file.ts ingest.json [truth-spec.json]
 */
import { readFileSync } from "node:fs";
import { parseBuildingSpecification } from "../../packages/design-schema/src/index.js";
import { compareSpecs, detectScale, extractedPlanSchema, planToBuildingSpec, recreationAccuracy } from "../../packages/recreate/src/index.js";
const r = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
if (!r.ok) throw new Error(JSON.stringify(r.error));
const plan = extractedPlanSchema.parse(r.plan);
const scale = detectScale(plan);
if ("error" in scale) throw new Error(scale.error);
const rec = planToBuildingSpec(plan, scale.metresPerUnit, { name: "check" });
console.log("scale", scale.method, scale.evidence, "| issues", plan.issues, rec.issues);
if (!rec.ok) process.exit(1);
const acc = recreationAccuracy(plan, scale.metresPerUnit, rec);
console.log(`rooms ${acc.roomsRecreated}/${acc.roomsSource}, area error max ${acc.maxAreaErrorPct.toFixed(3)} %, openings ${acc.openingsRecreated}/${acc.openingsSource}`);
if (process.argv[3]) {
  const t = parseBuildingSpecification(JSON.parse(readFileSync(process.argv[3], "utf8")));
  if (t.ok) {
    const c = compareSpecs(rec.spec!, t.spec);
    console.log(`vs truth: rooms ${c.roomsMatched}/${c.roomsExpected} within 2 %, max area error ${c.maxAreaErrorPct.toFixed(2)} %, openings ${c.openingsMatched}/${c.openingsExpected} within ${c.openingToleranceMm.toFixed(0)} mm (mean ${c.meanOpeningOffsetErrorMm?.toFixed(0)} mm), score ${c.score.toFixed(2)}`);
  }
}
