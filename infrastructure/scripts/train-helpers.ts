import { parseBuildingSpecification, type BuildingSpecification } from "@formgrid/design-schema";
export { comparePartSpecs, compareSpecs } from "@formgrid/recreate";
export function parseBuildingSpecificationForTest(raw: unknown): BuildingSpecification | null {
  const r = parseBuildingSpecification(raw);
  return r.ok ? r.spec : null;
}
