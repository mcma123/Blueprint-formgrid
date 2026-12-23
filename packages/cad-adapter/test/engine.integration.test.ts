/**
 * MCP integration tests against the REAL installed SolidCraft engine (§25).
 * Set FORMGRID_REQUIRE_ENGINE=1 (CI does) to fail instead of skip when the engine is missing.
 */
import { existsSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDesignSpecification, type DesignSpecification } from "@formgrid/design-schema";
import {
  buildFromSpec,
  CadError,
  CadSession,
  CommandRegistry,
  locateEngine,
  type EngineInfo,
} from "../src/index.js";

const root = resolve(import.meta.dirname, "..");
const work = join(root, ".test-work");
const cache = join(root, ".cache");

let engine: EngineInfo | undefined;
try {
  engine = await locateEngine();
} catch (e) {
  if (process.env.FORMGRID_REQUIRE_ENGINE === "1") throw e;
  console.warn(`SKIPPING engine tests: ${String(e)}`);
}

function spec(type: string, parameters: Record<string, number>): DesignSpecification {
  const r = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "ref",
    units: "mm",
    components: [{ id: "part", type, name: "Part", parameters }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

describe.skipIf(!engine)("SolidCraft engine (real)", () => {
  let registry: CommandRegistry;

  beforeAll(async () => {
    await rm(work, { recursive: true, force: true });
    registry = await CommandRegistry.discover(engine!, cache);
  }, 180_000);

  it("discovers the installed command registry", () => {
    expect(registry.size).toBeGreaterThan(1000);
    expect(registry.has("solid.box")).toBe(true);
    expect(existsSync(join(cache, `solidcraft-${engine!.version}.commands.v2.json`))).toBe(true);
  });

  it("rejects unknown, disallowed and invalid commands before they reach the engine", () => {
    const code = (fn: () => void) => {
      try {
        fn();
      } catch (e) {
        return (e as CadError).code;
      }
      return "none";
    };
    expect(code(() => registry.validate({ command: "solid.nope", params: {} }))).toBe(
      "UNKNOWN_COMMAND",
    );
    expect(code(() => registry.validate({ command: "file.export_step", params: {} }))).toBe(
      "COMMAND_NOT_ALLOWED",
    );
    expect(code(() => registry.validate({ command: "parameters.export", params: {} }))).toBe(
      "COMMAND_NOT_ALLOWED",
    );
    expect(
      code(() => registry.validate({ command: "solid.box", params: { length: 1, width: 1 } })),
    ).toBe("INVALID_PARAMS");
    expect(
      code(() =>
        registry.validate({
          command: "solid.box",
          params: { length: 1, width: 1, height: 1, evil: 1 },
        }),
      ),
    ).toBe("INVALID_PARAMS");
  });

  it("reference: rectangular box 10×5×2 mm", async () => {
    const r = await buildFromSpec({
      engine: engine!,
      registry,
      workDir: join(work, "box"),
      fileBase: "rev1",
      spec: spec("box", { length: 10, width: 5, height: 2 }),
    });
    expect(r.validation.status).toBe("geometry_validated");
    expect(r.measure.total.volume_mm3).toBeCloseTo(100, 6);
  }, 120_000);

  it("reference: open-top enclosure 120×80×40, 3 mm walls", async () => {
    const r = await buildFromSpec({
      engine: engine!,
      registry,
      workDir: join(work, "enclosure"),
      fileBase: "rev1",
      spec: spec("enclosure", { length: 120, width: 80, height: 40, wallThickness: 3 }),
    });
    expect(r.validation.status).toBe("geometry_validated");
    expect(r.measure.total.volume_mm3).toBeCloseTo(120 * 80 * 40 - 114 * 74 * 37, 3);
  }, 120_000);

  it("reference: simple cylinder Ø20 × 30", async () => {
    const r = await buildFromSpec({
      engine: engine!,
      registry,
      workDir: join(work, "cylinder"),
      fileBase: "rev1",
      spec: spec("cylinder", { diameter: 20, height: 30 }),
    });
    expect(r.validation.status).toBe("geometry_validated");
  }, 120_000);

  it("Raspberry Pi enclosure: holes + vents, saved, exported, parametric", async () => {
    const dir = join(work, "pi");
    const r = await buildFromSpec({
      engine: engine!,
      registry,
      workDir: dir,
      fileBase: "rev1",
      spec: spec("enclosure", {
        length: 100,
        width: 75,
        height: 35,
        wallThickness: 2.5,
        holeDiameter: 2.7,
        holeSpacingX: 58,
        holeSpacingY: 49,
        ventSlotCount: 6,
        ventSlotWidth: 3,
        ventSlotHeight: 12,
      }),
      exports: ["glb", "step", "stl"],
    });
    expect(r.validation.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.inspection.timeline.map((f) => f.type)).toContain("HoleFeature");

    const kinds = r.files.map((f) => f.kind);
    expect(kinds).toEqual(["native", "glb", "step", "stl"]);
    for (const f of r.files) {
      expect(f.bytes).toBeGreaterThan(100);
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
    }
    const glb = await readFile(r.files[1]!.path);
    expect(glb.subarray(0, 4).toString("ascii")).toBe("glTF");
    const step = await readFile(r.files[2]!.path, "utf8");
    expect(step.startsWith("ISO-10303-21")).toBe(true);

    // Re-open the native file and change a parameter: holes and slots must follow the walls.
    const s = await CadSession.start({ engine: engine!, registry, workDir: dir });
    try {
      await s.open("rev1");
      await s.setParameter("part_length", "130 mm");
      const m = await s.measure();
      expect(m.bodies[0]!.bbox.max[0]).toBeCloseTo(130, 6);
      expect(m.total.volume_mm3).toBeCloseTo(
        r.translated.expected.volumeMm3 + 30 * (75 * 35 - 70 * 32.5),
        3,
      );
      const t = await s.inspect();
      expect(t.timeline.filter((f) => f.error)).toEqual([]);
    } finally {
      await s.close();
    }
  }, 180_000);

  it("refuses file names that could escape the project folder", async () => {
    const s = await CadSession.start({ engine: engine!, registry, workDir: join(work, "paths") });
    try {
      expect(() => s.filePath("../escape", "sc")).toThrow(CadError);
      expect(() => s.filePath("a/b", "sc")).toThrow(CadError);
      expect(() => s.filePath("ok", "exe;rm")).toThrow(CadError);
    } finally {
      await s.close();
    }
  }, 60_000);

  it("reports engine failures honestly instead of producing a model", async () => {
    await expect(
      buildFromSpec({
        engine: engine!,
        registry,
        workDir: join(work, "bad"),
        fileBase: "rev1",
        spec: spec("enclosure", { length: 10, width: 10, height: 10, wallThickness: 6 }),
      }),
    ).rejects.toMatchObject({ code: "TRANSLATION_FAILED" });
  });
});
