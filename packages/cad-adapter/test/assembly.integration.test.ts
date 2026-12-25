/**
 * Phase 4 reference test: a simple mechanical assembly built by the real engine. Each part is
 * measured where it was placed; the engine's interference check must find overlaps.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDesignSpecification, type DesignSpecification } from "@formgrid/design-schema";
import {
  buildAssemblyFromSpec,
  CommandRegistry,
  locateEngine,
  type EngineInfo,
} from "../src/index.js";

const root = resolve(import.meta.dirname, "..");
let engine: EngineInfo | null = null;
try {
  engine = await locateEngine();
} catch (e) {
  if (process.env.FORMGRID_REQUIRE_ENGINE) throw e;
}
const run = engine ? describe : describe.skip;

function assembly(postZ: number, extra: unknown[] = []): DesignSpecification {
  const r = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "Post on plate",
    units: "mm",
    materials: [{ id: "al", name: "Aluminum", source: "user" }],
    components: [
      {
        id: "plate",
        type: "box",
        name: "Base plate",
        materialId: "al",
        parameters: { length: 100, width: 60, height: 10 },
      },
      {
        id: "post",
        type: "cylinder",
        name: "Post",
        materialId: "al",
        parameters: { diameter: 20, height: 50 },
        placement: { position: [50, 30, postZ] },
      },
      ...extra,
    ],
    relationships: [{ type: "mountedOn", source: "post", target: "plate" }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

run("assemblies on the real engine (Phase 4)", () => {
  let registry: CommandRegistry;
  const dirs: string[] = [];
  beforeAll(async () => {
    registry = await CommandRegistry.discover(engine!, join(root, ".test-work", "cache"));
  });
  afterAll(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });
  const build = async (spec: DesignSpecification) => {
    const workDir = await mkdtemp(join(tmpdir(), "fg-asm-"));
    dirs.push(workDir);
    return buildAssemblyFromSpec({
      engine: engine!,
      registry,
      workDir,
      fileBase: "design",
      spec,
      exports: ["glb", "step"],
    });
  };

  it("reference: post standing on a plate, each part measured where placed, no interference", async () => {
    const r = await build(assembly(10));
    expect(r.validation.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.validation.status).toBe("geometry_validated");
    const post = r.assembly.parts.find((p) => p.id === "post")!;
    expect(post.bboxMin).toEqual([40, 20, 10]);
    const body = r.measure.bodies.find((b) => b.name === "Post")!;
    expect(body.bbox.min[2]).toBeCloseTo(10, 6);
    expect(body.volume_mm3).toBeCloseTo(Math.PI * 100 * 50, 3);
    expect(r.assembly.interferences).toEqual([]);
    // Aluminium 2.7 g/cm³: plate 60 cm³ → 162 g.
    expect(r.assembly.parts.find((p) => p.id === "plate")!.massG).toBeCloseTo(162, 6);
    expect(existsSync(r.files.find((f) => f.kind === "step")!.path)).toBe(true);
  }, 180_000);

  it("finds the overlap when the post is sunk 5 mm into the plate", async () => {
    const r = await build(assembly(5));
    expect(r.validation.status).toBe("validation_failed");
    const clash = r.validation.findings.find((f) => f.check === "componentInterference")!;
    expect(clash.severity).toBe("error");
    expect(r.assembly.interferences[0]!.volume_mm3).toBeCloseTo(Math.PI * 100 * 5, 3);
  }, 180_000);

  it("moves the first (grounded) part too", async () => {
    const spec = assembly(10);
    spec.components[0]!.placement = { position: [-200, 0, 0] };
    const r = await build(spec);
    expect(r.validation.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r.measure.bodies.find((b) => b.name === "Base plate")!.bbox.min[0]).toBeCloseTo(-200, 6);
  }, 180_000);

  it("turns a part a quarter turn about X exactly as predicted", async () => {
    const roller = {
      id: "roller",
      type: "cylinder",
      name: "Roller",
      parameters: { diameter: 20, height: 80 },
      placement: { position: [150, 70, 30], rotation: { axis: "X", angleDeg: 90 } },
    };
    const r = await build(assembly(10, [roller]));
    const part = r.validation.findings.find((f) => f.check === "part.roller")!;
    expect(part.severity, part.message).toBe("info");
    expect(r.validation.status).toBe("geometry_validated");
  }, 180_000);
});

run("rounded corners on the real engine (Phase 4, 4.2.5)", () => {
  it("fillets the four vertical edges with the exact analytic volume", async () => {
    const registry = await CommandRegistry.discover(engine!, join(root, ".test-work", "cache"));
    const workDir = await mkdtemp(join(tmpdir(), "fg-fillet-"));
    try {
      const r = parseDesignSpecification({
        schemaVersion: "1.0",
        projectType: "mechanical",
        name: "Rounded plate",
        units: "mm",
        components: [
          {
            id: "part",
            type: "plate",
            name: "Rounded plate",
            parameters: {
              length: 100,
              width: 60,
              thickness: 5,
              cornerRadius: 8,
              holeDiameter: 4,
              holeSpacingX: 80,
              holeSpacingY: 40,
            },
          },
        ],
      });
      if (!r.ok) throw new Error(JSON.stringify(r.issues));
      const { buildFromSpec } = await import("../src/index.js");
      const out = await buildFromSpec({
        engine: engine!,
        registry,
        workDir,
        fileBase: "design",
        spec: r.spec,
        exports: ["step"],
      });
      const body = out.measure.bodies[0]!;
      const expected = 100 * 60 * 5 - (4 - Math.PI) * 64 * 5 - 4 * Math.PI * 4 * 5;
      expect(body.volume_mm3).toBeCloseTo(expected, 3);
      expect(out.validation.findings.filter((f) => f.severity === "error")).toEqual([]);
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }, 180_000);
});

run("additional export formats on the real engine (Phase 4, 4.9)", () => {
  it("writes IGES, OBJ and 3MF that pass their signature checks", async () => {
    const registry = await CommandRegistry.discover(engine!, join(root, ".test-work", "cache"));
    const workDir = await mkdtemp(join(tmpdir(), "fg-exp-"));
    try {
      const r = parseDesignSpecification({
        schemaVersion: "1.0",
        projectType: "mechanical",
        name: "Export box",
        units: "mm",
        components: [
          {
            id: "part",
            type: "box",
            name: "Box",
            parameters: { length: 40, width: 30, height: 20 },
          },
        ],
      });
      if (!r.ok) throw new Error(JSON.stringify(r.issues));
      const { buildFromSpec } = await import("../src/index.js");
      const out = await buildFromSpec({
        engine: engine!,
        registry,
        workDir,
        fileBase: "design",
        spec: r.spec,
        exports: ["iges", "obj", "3mf"],
      });
      for (const kind of ["iges", "obj", "3mf"]) {
        const f = out.validation.findings.find((x) => x.check === `export.${kind}`);
        expect(f?.severity, f?.message).toBe("info");
      }
      expect(out.validation.status).toBe("geometry_validated");
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  }, 180_000);
});
