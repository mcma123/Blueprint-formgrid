/**
 * Free-form parts (Phase 9) against the REAL SolidCraft engine: each operation is built through
 * the deterministic translator and measured; volumes are compared with analytic values where a
 * closed form exists. FORMGRID_REQUIRE_ENGINE=1 fails instead of skipping without the engine.
 */
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseDesignSpecification, type DesignSpecification } from "@formgrid/design-schema";
import { buildFromSpec, CommandRegistry, locateEngine, type EngineInfo } from "../src/index.js";

const root = resolve(import.meta.dirname, "..");
const work = join(root, ".test-work", "form");
let engine: EngineInfo | undefined;
try {
  engine = await locateEngine();
} catch (e) {
  if (process.env.FORMGRID_REQUIRE_ENGINE === "1") throw e;
}

function form(operations: unknown[], units: "mm" | "cm" = "mm"): DesignSpecification {
  const r = parseDesignSpecification({
    schemaVersion: "1.0",
    projectType: "mechanical",
    name: "free-form",
    units,
    components: [{ id: "part", type: "form", name: "Part", form: { operations } }],
  });
  if (!r.ok) throw new Error(JSON.stringify(r.issues));
  return r.spec;
}

describe.skipIf(!engine)("free-form parts on the real engine", () => {
  let registry: CommandRegistry;
  beforeAll(async () => {
    await rm(work, { recursive: true, force: true });
    registry = await CommandRegistry.discover(engine!, join(root, ".cache"));
  }, 180_000);
  const build = (name: string, spec: DesignSpecification) =>
    buildFromSpec({ engine: engine!, registry, workDir: join(work, name), fileBase: "rev1", spec });

  it("revolves an arc profile, then cuts a bore and a slot (the agent's knob example)", async () => {
    const r = await build(
      "knob",
      form([
        {
          op: "revolve",
          center: [0, 0],
          profile: {
            shape: "path",
            start: [0, 0],
            segments: [
              { type: "line", to: [20, 0] },
              { type: "arc", through: [24, 10], to: [20, 20] },
              { type: "line", to: [0, 20] },
              { type: "line", to: [0, 0] },
            ],
          },
        },
        { op: "cylinder", base: [0, 0, -1], axis: "Z", diameter: 6, height: 15, mode: "cut" },
        { op: "box", corner: [-2, -30, 17], size: [4, 60, 4], mode: "cut" },
      ]),
    );
    expect(r.validation.status).toBe("geometry_validated");
    expect(r.measure.bodies).toHaveLength(1);
    expect(r.measure.bodies[0]!.bbox.max[2]).toBeCloseTo(20, 6);
    expect(r.measure.bodies[0]!.bbox.max[0]).toBeGreaterThan(23.9);
  }, 180_000);

  it("unites sphere, cone and an off-centre revolve, and cuts a torus groove", async () => {
    const r = await build(
      "csg",
      form([
        { op: "cylinder", base: [0, 0, 0], axis: "Z", diameter: 30, height: 20 },
        { op: "sphere", center: [0, 0, 20], diameter: 30 },
        { op: "cone", base: [0, 0, 34], axis: "Z", diameter: 10, topDiameter: 0, height: 15 },
        { op: "torus", center: [0, 0, 10], major: 15, minor: 2, mode: "cut" },
        {
          op: "revolve",
          center: [40, 0],
          profile: {
            shape: "path",
            start: [0, 0],
            segments: [
              { type: "line", to: [5, 0] },
              { type: "line", to: [5, 10] },
              { type: "line", to: [0, 10] },
              { type: "line", to: [0, 0] },
            ],
          },
        },
      ]),
    );
    // Two separate lumps (the revolve at x = 40 does not touch): reported, not hidden.
    expect(r.measure.bodies.length).toBeGreaterThanOrEqual(1);
    expect(r.measure.total.volume_mm3).toBeGreaterThan(0);
    const xs = r.measure.bodies.map((b) => b.bbox.max[0]);
    expect(Math.max(...xs)).toBeCloseTo(45, 4);
  }, 180_000);

  it("intersects with an arc profile: a quarter disc, exact volume", async () => {
    const r = await build(
      "quarter",
      form([
        { op: "box", corner: [0, 0, 0], size: [40, 40, 10] },
        {
          op: "extrude",
          plane: { origin: [0, 0, -1], xDir: [1, 0, 0], yDir: [0, 1, 0] },
          profile: {
            shape: "path",
            start: [0, 0],
            segments: [
              { type: "line", to: [30, 0] },
              { type: "arc", through: [21.2132034356, 21.2132034356], to: [0, 30] },
              { type: "line", to: [0, 0] },
            ],
          },
          distance: 12,
          mode: "intersect",
        },
      ]),
    );
    expect(r.validation.status).toBe("geometry_validated");
    expect(r.measure.total.volume_mm3).toBeCloseTo((Math.PI * 900 * 10) / 4, 2);
  }, 180_000);

  it("extrudes a side profile along −Y, lofts, sweeps a bent bar, shells and fillets", async () => {
    const r = await build(
      "mix",
      form([
        { op: "box", corner: [0, 0, 0], size: [60, 40, 30] },
        { op: "shell", openFaces: [[30, 20, 30]], thickness: 3 },
        { op: "fillet", edges: [[0, 0, 15]], radius: 4 },
        {
          op: "loft",
          sections: [
            { z: 30, profile: { shape: "circle", center: [30, 20], radius: 8 } },
            { z: 50, profile: { shape: "circle", center: [30, 20], radius: 3 } },
          ],
        },
        {
          op: "sweep",
          plane: { origin: [0, 20, 0], xDir: [1, 0, 0], yDir: [0, 0, 1] },
          path: {
            start: [5, 3],
            segments: [
              { type: "line", to: [5, 40] },
              { type: "arc", through: [10.8579, 54.1421], to: [25, 60] },
            ],
          },
          diameter: 4,
        },
        {
          op: "extrude",
          plane: { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1] },
          profile: { shape: "circle", center: [45, 15], radius: 5 },
          distance: 10,
          mode: "cut",
        },
      ]),
    );
    expect(r.measure.total.volume_mm3).toBeGreaterThan(0);
    expect(r.validation.findings.find((f) => f.check === "featureErrors")?.severity).not.toBe(
      "error",
    );
  }, 180_000);

  it("scales a form part given in centimetres to millimetres", async () => {
    const r = await build("cm", form([{ op: "box", corner: [0, 0, 0], size: [2, 3, 4] }], "cm"));
    expect(r.measure.total.volume_mm3).toBeCloseTo(20 * 30 * 40, 3);
  }, 120_000);
});
