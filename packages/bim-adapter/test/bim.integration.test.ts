import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import * as WebIFC from "web-ifc";
import house from "../../design-schema/fixtures/buildings/three-bedroom-house.json" with { type: "json" };
import {
  buildingExpectation,
  parseBuildingSpecification,
  programmeLayouts,
} from "@formgrid/design-schema";
import { validateBuilding } from "@formgrid/geometry-validation";
import { BimError, bimEngineVersion, locatePython, runBimBuild } from "../src/index.js";

let python: string | null = null;
try {
  python = locatePython();
} catch (e) {
  if (process.env.FORMGRID_REQUIRE_ENGINE) throw e;
}
const engine = python ? describe : describe.skip;

engine("IfcOpenShell worker through the adapter", () => {
  const roots: string[] = [];
  afterAll(async () => {
    for (const r of roots) await rm(r, { recursive: true, force: true });
  });
  const root = async () => {
    const r = await mkdtemp(join(tmpdir(), "fg-bim-"));
    roots.push(r);
    return r;
  };

  it("reports the pinned engine version", async () => {
    expect((await bimEngineVersion(python!)).ifcopenshell).toBe("0.9.0.post1");
  }, 60_000);

  it("builds the house and the IFC opens in a third-party parser (That Open web-ifc)", async () => {
    const workRoot = await root();
    const { files, report } = await runBimBuild({
      spec: house,
      workRoot,
      jobDir: join(workRoot, "p1", "j1"),
      revision: 1,
      python: python!,
    });
    expect(files.map((f) => f.kind).sort()).toEqual(
      ["elevations_svg", "glb", "ifc", "plan_svg", "section_svg"].sort(),
    );
    expect(report.counts.IfcSpace).toBe(8);
    expect(report.schemaIssues).toEqual([]);

    const ifc = files.find((f) => f.kind === "ifc")!;
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const model = api.OpenModel(new Uint8Array(await readFile(ifc.path)));
    try {
      expect(api.GetModelSchema(model)).toBe("IFC4");
      const count = (t: number) => api.GetLineIDsWithType(model, t).size();
      expect(count(WebIFC.IFCWALL)).toBe(report.counts.IfcWall);
      expect(count(WebIFC.IFCSPACE)).toBe(8);
      expect(count(WebIFC.IFCDOOR)).toBe(9);
      expect(count(WebIFC.IFCWINDOW)).toBe(7);
      expect(count(WebIFC.IFCRELVOIDSELEMENT)).toBe(16);
      // web-ifc's own geometry kernel tessellates every element with a body.
      let meshes = 0;
      let triangles = 0;
      api.StreamAllMeshes(model, (mesh) => {
        meshes++;
        for (let i = 0; i < mesh.geometries.size(); i++) {
          const g = api.GetGeometry(model, mesh.geometries.get(i).geometryExpressID);
          triangles += g.GetIndexDataSize() / 3;
          g.delete();
        }
      });
      expect(meshes).toBeGreaterThanOrEqual(report.elements.length);
      expect(triangles).toBeGreaterThan(100);
    } finally {
      api.CloseModel(model);
    }
  }, 120_000);

  it("builds every generated layout alternative of a house programme and validates it", async () => {
    const layouts = programmeLayouts({
      name: "Generated house",
      rooms: [
        { name: "Living room", type: "living", areaM2: 28 },
        { name: "Kitchen", type: "kitchen", areaM2: 16 },
        { name: "Double garage", type: "garage", areaM2: null },
        { name: "Bedroom 1", type: "bedroom", areaM2: 15 },
        { name: "Bedroom 2", type: "bedroom", areaM2: null },
        { name: "Bedroom 3", type: "bedroom", areaM2: null },
        { name: "Bathroom", type: "bathroom", areaM2: null },
      ],
      storeyHeightMm: null,
      exteriorWallMm: null,
      interiorWallMm: null,
      garageCars: 2,
    });
    for (const [i, l] of layouts.entries()) {
      const parsed = parseBuildingSpecification(l.spec);
      if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
      const workRoot = await root();
      const { report } = await runBimBuild({
        spec: parsed.spec,
        workRoot,
        jobDir: join(workRoot, `alt${i}`),
        revision: 1,
        python: python!,
      });
      const v = validateBuilding({
        expected: buildingExpectation(parsed.spec),
        measured: report,
        exports: [],
      });
      expect(
        v.findings.filter((f) => f.severity === "error"),
        l.label,
      ).toEqual([]);
      expect(v.status).toBe("geometry_validated");
    }
  }, 180_000);

  it("builds a two-storey house whose IFC web-ifc reads with both storeys and the stair", async () => {
    const two = JSON.parse(
      await readFile(
        new URL("../../design-schema/fixtures/buildings/two-storey-house.json", import.meta.url),
        "utf8",
      ),
    ) as unknown;
    const parsed = parseBuildingSpecification(two);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    const workRoot = await root();
    const { files, report } = await runBimBuild({
      spec: parsed.spec,
      workRoot,
      jobDir: join(workRoot, "two"),
      revision: 1,
      python: python!,
    });
    const v = validateBuilding({
      expected: buildingExpectation(parsed.spec),
      measured: report,
      exports: [],
    });
    expect(v.findings.filter((f) => f.severity === "error")).toEqual([]);
    const api = new WebIFC.IfcAPI();
    await api.Init();
    const model = api.OpenModel(
      new Uint8Array(await readFile(files.find((f) => f.kind === "ifc")!.path)),
    );
    try {
      expect(api.GetLineIDsWithType(model, WebIFC.IFCBUILDINGSTOREY).size()).toBe(2);
      expect(api.GetLineIDsWithType(model, WebIFC.IFCSTAIR).size()).toBe(1);
    } finally {
      api.CloseModel(model);
    }
  }, 120_000);

  it("refuses a job directory outside the work root", async () => {
    const workRoot = await root();
    await expect(
      runBimBuild({
        spec: house,
        workRoot,
        jobDir: join(workRoot, "..", "elsewhere"),
        revision: 1,
        python: python!,
      }),
    ).rejects.toMatchObject({ code: "PATH_OUTSIDE_WORKROOT" });
  });

  it("returns the engine's typed error for an unbuildable spec", async () => {
    const workRoot = await root();
    const bad = JSON.parse(JSON.stringify(house)) as typeof house;
    bad.building.storeys[0]!.openings[0]!.offset = 99999;
    const err = await runBimBuild({
      spec: bad,
      workRoot,
      jobDir: join(workRoot, "j"),
      revision: 1,
      python: python!,
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BimError);
    expect((err as BimError).code).toBe("SPEC_INVALID");
  }, 60_000);
});
