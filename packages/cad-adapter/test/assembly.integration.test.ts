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
      drawing: {
        title: "Post on plate",
        partNumber: "FG-TEST",
        revision: 1,
        date: "2026-12-25",
        description: "Assembly",
      },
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
    expect(r.files.map((f) => f.kind)).toEqual(
      expect.arrayContaining(["drawing_svg", "drawing_pdf", "drawing_dxf"]),
    );
    expect(r.validation.findings.find((f) => f.check === "drawing")?.severity).toBe("info");
  }, 180_000);

  it("finds the overlap when the post is sunk 5 mm into the plate", async () => {
    const r = await build(assembly(5));
    expect(r.validation.status).toBe("validation_failed");
    const clash = r.validation.findings.find((f) => f.check === "componentInterference")!;
    expect(clash.severity).toBe("error");
    expect(r.assembly.interferences[0]!.volume_mm3).toBeCloseTo(Math.PI * 100 * 5, 3);
  }, 180_000);

  it("joints: a revolute joint leaves the post one rotation, a rigid one none", async () => {
    const spec = assembly(10);
    spec.joints = [
      { id: "pivot", type: "revolute", a: "plate", b: "post", origin: [50, 30, 10], axis: "Z" },
    ];
    const r = await build(spec);
    expect(r.assembly.joints).toMatchObject([
      { id: "pivot", type: "revolute", dof: 1, expectedDof: 1 },
    ]);
    expect(r.validation.findings.find((f) => f.check === "joints")?.severity).toBe("info");
    spec.joints = [
      { id: "fix", type: "rigid", a: "plate", b: "post", origin: [50, 30, 10], axis: "Z" },
    ];
    const r2 = await build(spec);
    expect(r2.assembly.joints[0]!.dof).toBe(0);
  }, 240_000);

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

run("chamfer and boolean cut on the real engine (Phase 4, 4.2.5)", () => {
  it("bevels a box and cuts a tube with exact volumes", async () => {
    const registry = await CommandRegistry.discover(engine!, join(root, ".test-work", "cache"));
    const { buildFromSpec } = await import("../src/index.js");
    for (const [type, parameters, volume] of [
      ["box", { length: 60, width: 40, height: 20, chamferSize: 5 }, 60 * 40 * 20 - 2 * 25 * 20],
      ["tube", { outerDiameter: 30, innerDiameter: 20, height: 50 }, Math.PI * (225 - 100) * 50],
      [
        "shaft",
        { diameter1: 20, length1: 30, diameter2: 12, length2: 30 },
        Math.PI * (100 * 30 + 36 * 30),
      ],
      [
        "taper",
        { bottomLength: 80, bottomWidth: 60, topLength: 40, topWidth: 20, height: 50 },
        (50 / 6) * (4800 + 800 + 4 * 2400),
      ],
      [
        "bentRod",
        { diameter: 10, leg1: 60, leg2: 50, bendRadius: 15 },
        25 * Math.PI * (45 + 7.5 * Math.PI + 35),
      ],
    ] as const) {
      const workDir = await mkdtemp(join(tmpdir(), "fg-feat-"));
      try {
        const r = parseDesignSpecification({
          schemaVersion: "1.0",
          projectType: "mechanical",
          name: type,
          units: "mm",
          components: [{ id: "part", type, name: "Part", parameters }],
        });
        if (!r.ok) throw new Error(JSON.stringify(r.issues));
        const out = await buildFromSpec({
          engine: engine!,
          registry,
          workDir,
          fileBase: "design",
          spec: r.spec,
          exports: ["step"],
        });
        expect(out.measure.bodies).toHaveLength(1);
        expect(out.measure.bodies[0]!.volume_mm3).toBeCloseTo(volume, 3);
        expect(
          out.validation.findings.filter((f) => f.severity === "error"),
          type,
        ).toEqual([]);
      } finally {
        await rm(workDir, { recursive: true, force: true });
      }
    }
  }, 240_000);
});

run("import on the real engine (Phase 4, 4.9.1)", () => {
  it("round-trips STEP, IGES, STL and OBJ: exported, imported again, same volume", async () => {
    const registry = await CommandRegistry.discover(engine!, join(root, ".test-work", "cache"));
    const { buildFromSpec, importFromFile } = await import("../src/index.js");
    const a = await mkdtemp(join(tmpdir(), "fg-imp-a-"));
    try {
      const r = parseDesignSpecification({
        schemaVersion: "1.0",
        projectType: "mechanical",
        name: "Src",
        units: "mm",
        components: [
          {
            id: "part",
            type: "tube",
            name: "Tube",
            parameters: { outerDiameter: 30, innerDiameter: 20, height: 50 },
          },
        ],
      });
      if (!r.ok) throw new Error(JSON.stringify(r.issues));
      const built = await buildFromSpec({
        engine: engine!,
        registry,
        workDir: a,
        fileBase: "design",
        spec: r.spec,
        exports: ["step", "iges", "stl", "obj"],
      });
      const exact = Math.PI * 125 * 50;
      const results: Record<string, unknown> = {};
      for (const [kind, format, tol] of [
        ["step", "step", 1e-6],
        ["iges", "igs", 1e-6],
        ["stl", "stl", 0.02],
        ["obj", "obj", 0.02],
      ] as const) {
        const b = await mkdtemp(join(tmpdir(), "fg-imp-b-"));
        try {
          const src = built.files.find((f) => f.kind === kind)!.path;
          const imp = await importFromFile({
            engine: engine!,
            registry,
            workDir: b,
            fileBase: "design",
            sourcePath: src,
            format,
            exports: ["glb"],
          });
          results[format] = {
            bodies: imp.measure.bodies.length,
            volume: imp.measure.total.volume_mm3,
            status: imp.validation.status,
          };
          expect(imp.measure.bodies.length, format).toBeGreaterThan(0);
          expect(Math.abs(imp.measure.total.volume_mm3 - exact) / exact, format).toBeLessThan(tol);
          expect(imp.validation.status, format).toBe("requires_engineering_review");
        } finally {
          await rm(b, { recursive: true, force: true });
        }
      }
      console.log("import results", JSON.stringify(results));
    } finally {
      await rm(a, { recursive: true, force: true });
    }
  }, 400_000);
});

run("imported parts through buildFromSpec (Phase 4, 4.9.1)", () => {
  it("a DXF outline is extruded and a STEP file imported, both capped at engineering review", async () => {
    const registry = await CommandRegistry.discover(engine!, join(root, ".test-work", "cache"));
    const { buildFromSpec } = await import("../src/index.js");
    const { writeFile } = await import("node:fs/promises");
    const dir = await mkdtemp(join(tmpdir(), "fg-impspec-"));
    try {
      // A 100 × 60 outline with two Ø8 holes, written as DXF R12 text.
      const ent = (s: string[]) => s.join("\n");
      const line = (x1: number, y1: number, x2: number, y2: number) =>
        ent(["0", "LINE", "8", "0", "10", `${x1}`, "20", `${y1}`, "11", `${x2}`, "21", `${y2}`]);
      const circle = (x: number, y: number, r: number) =>
        ent(["0", "CIRCLE", "8", "0", "10", `${x}`, "20", `${y}`, "40", `${r}`]);
      const dxf = ent([
        "0",
        "SECTION",
        "2",
        "HEADER",
        "9",
        "$INSUNITS",
        "70",
        "4",
        "0",
        "ENDSEC",
        "0",
        "SECTION",
        "2",
        "ENTITIES",
        line(0, 0, 100, 0),
        line(100, 0, 100, 60),
        line(100, 60, 0, 60),
        line(0, 60, 0, 0),
        circle(20, 30, 4),
        circle(80, 30, 4),
        "0",
        "ENDSEC",
        "0",
        "EOF",
      ]);
      await writeFile(join(dir, "outline.dxf"), dxf);
      const work = await mkdtemp(join(tmpdir(), "fg-impspec-w-"));
      const r = parseDesignSpecification({
        schemaVersion: "1.0",
        projectType: "mechanical",
        name: "Plate",
        units: "mm",
        components: [
          {
            id: "part",
            type: "imported",
            name: "Plate",
            parameters: { thickness: 5 },
            source: {
              format: "dxf",
              artifactId: "a",
              storageKey: "projects/p/attachments/a/outline.dxf",
              fileName: "outline.dxf",
            },
          },
        ],
      });
      if (!r.ok) throw new Error(JSON.stringify(r.issues));
      const out = await buildFromSpec({
        engine: engine!,
        registry,
        workDir: work,
        fileBase: "design",
        spec: r.spec,
        exports: ["glb", "step"],
        importSourcePath: join(dir, "outline.dxf"),
      });
      expect(out.measure.total.volume_mm3).toBeCloseTo((6000 - 2 * Math.PI * 16) * 5, 3);
      expect(out.validation.status).toBe("requires_engineering_review");
      await rm(work, { recursive: true, force: true });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
