/**
 * Phase 8 backend: canvas edits (3D handles, typed dimensions, assembly moves, BOM quantities)
 * and floor-plan edits go through the same gates as every other change: edit rights, the
 * revision the user started from, and the deterministic specification checks.
 */
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import studio from "../../packages/design-schema/fixtures/buildings/single-storey-openings.json" with { type: "json" };
import { buildingToForm, parseBuildingSpecification } from "../../packages/design-schema/src/index";
import { setup, signUp, WORKER_SECRET } from "./setup";

type T = ReturnType<typeof setup>;

async function errorCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e);
  }
  return "no error";
}

const assembly = {
  schemaVersion: "1.0",
  projectType: "mechanical",
  name: "Post on plate",
  units: "mm",
  components: [
    {
      id: "plate",
      type: "box",
      name: "Base plate",
      parameters: { length: 100, width: 60, height: 10 },
    },
    {
      id: "post",
      type: "cylinder",
      name: "Post",
      quantity: 2,
      parameters: { diameter: 20, height: 50 },
      placement: { position: [50, 30, 10] },
    },
  ],
  relationships: [{ type: "mountedOn", source: "post", target: "plate" }],
};

const file = (base: string, kind: string, name: string) => ({
  kind,
  storageKey: `${base}/${name}`,
  bytes: 10,
  sha256: "a".repeat(64),
  mimeType: "application/octet-stream",
  fileName: name,
});

async function completeCad(t: T) {
  const claim = (await t.mutation(api.worker.claimJob, {
    secret: WORKER_SECRET,
    workerId: "cad-1",
  }))!;
  const base = `projects/${claim.projectId}/jobs/${claim.jobId}`;
  const { revisionId } = await t.mutation(api.worker.completeJob, {
    secret: WORKER_SECRET,
    workerId: "cad-1",
    jobId: claim.jobId,
    engineVersion: "0.69.1",
    parameters: [],
    commands: [],
    operations: [],
    features: [],
    measured: { volumeMm3: 75708, bboxMin: [0, 0, 0], bboxMax: [100, 60, 60], bodyCount: 2 },
    validation: {
      status: "geometry_validated",
      findings: [{ check: "dimensionX", severity: "info", message: "ok" }],
    },
    files: [file(base, "native", "design.sc") as never],
  });
  return revisionId;
}

async function completeBim(t: T) {
  const claim = (await t.mutation(api.worker.claimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    engines: ["ifcopenshell"],
  }))!;
  const base = `projects/${claim.projectId}/jobs/${claim.jobId}`;
  const { revisionId } = await t.mutation(api.worker.completeBimJob, {
    secret: WORKER_SECRET,
    workerId: "bim-1",
    jobId: claim.jobId,
    engineVersion: "IfcOpenShell 0.9.0.post1",
    parameters: [],
    operations: [],
    measured: { volumeMm3: 1e9, bboxMin: [0, 0, 0], bboxMax: [8400, 4000, 2950], bodyCount: 12 },
    building: {
      ifcSchema: "IFC4",
      storeys: [{ name: "Ground floor", elevationM: 0 }],
      spaces: [],
      netFloorAreaM2: 30,
      counts: { IfcWall: 5 },
      elements: [],
    },
    validation: {
      status: "geometry_validated",
      findings: [{ check: "area", severity: "info", message: "ok" }],
    },
    files: [file(base, "ifc", "building.ifc") as never],
  });
  return revisionId;
}

const latestSpec = (t: T, projectId: Id<"projects">) =>
  t.run(
    async (ctx) =>
      (
        await ctx.db
          .query("designSpecifications")
          .withIndex("by_project", (q) => q.eq("projectId", projectId))
          .order("desc")
          .first()
      )?.spec as Record<string, never>,
  );

describe("canvas edits (Phase 8)", () => {
  it("applies handles, moves and quantities as one checked build of the current revision", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Rig",
      category: "mechanical",
    });
    await alice.mutation(api.specifications.submitSpec, { projectId, spec: assembly });
    const rev1 = await completeCad(t);

    const { jobId } = await alice.mutation(api.specifications.applyCanvasEdits, {
      projectId,
      baseRevisionId: rev1,
      edits: [
        { componentId: "plate", op: "param", key: "length", value: 12, unit: "cm" },
        { componentId: "post", op: "placement", position: [60, 30, 10] },
        { componentId: "post", op: "quantity", quantity: 4 },
      ],
    });
    expect(jobId).toBeTruthy();
    const s = (await latestSpec(t, projectId)) as unknown as {
      components: {
        id: string;
        parameters: Record<string, unknown>;
        quantity: number;
        placement?: { position: number[] };
      }[];
      requirements: { id: string; text: string }[];
    };
    const plate = s.components.find((c) => c.id === "plate")!;
    const post = s.components.find((c) => c.id === "post")!;
    expect(plate.parameters.length).toBe(120);
    expect(post.quantity).toBe(4);
    expect(post.placement?.position).toEqual([60, 30, 10]);
    expect(s.requirements.find((r) => r.id === "canvas-edit")?.text).toContain("post quantity=4");

    // Bad values never reach the engine.
    await completeCad(t);
    const rev2 = (await alice.query(api.projects.get, { projectId })).currentRevisionId!;
    for (const edits of [
      [{ componentId: "post", op: "quantity" as const, quantity: 0 }],
      [{ componentId: "ghost", op: "quantity" as const, quantity: 2 }],
      [{ componentId: "plate", op: "param" as const, key: "length", value: -5 }],
      [{ componentId: "plate", op: "param" as const, key: "length", value: 5, unit: "furlong" }],
      [{ componentId: "post", op: "placement" as const, position: [1, 2] }],
      [],
    ])
      expect(
        await errorCode(
          alice.mutation(api.specifications.applyCanvasEdits, {
            projectId,
            baseRevisionId: rev2,
            edits,
          }),
        ),
      ).toBe("INVALID_INPUT");
    // Edits made against an older revision are refused, not merged silently.
    expect(
      await errorCode(
        alice.mutation(api.specifications.applyCanvasEdits, {
          projectId,
          baseRevisionId: rev1,
          edits: [{ componentId: "post", op: "quantity", quantity: 3 }],
        }),
      ),
    ).toBe("INVALID_STATE");
  });

  it("a viewer cannot edit on the canvas or the plan", async () => {
    const t = setup();
    const own = await signUp(t, "owner1");
    const vic = await signUp(t, "viewer1");
    const projectId = await own.mutation(api.projects.create, {
      name: "Rig",
      category: "mechanical",
    });
    await own.mutation(api.specifications.submitSpec, { projectId, spec: assembly });
    const rev = await completeCad(t);
    await own.mutation(api.sharing.invite, { projectId, username: "viewer1", role: "viewer" });
    const [inv] = await vic.query(api.sharing.myInvites, {});
    await vic.mutation(api.sharing.answerInvite, { inviteId: inv!._id, accept: true });
    expect(
      await errorCode(
        vic.mutation(api.specifications.applyCanvasEdits, {
          projectId,
          baseRevisionId: rev,
          edits: [{ componentId: "post", op: "quantity", quantity: 3 }],
        }),
      ),
    ).not.toBe("no error");
  });

  it("floor-plan edits are validated like the building form and need the current revision", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Studio",
      category: "architectural",
    });
    await alice.mutation(api.specifications.submitBuilding, { projectId, spec: studio });
    const rev1 = await completeBim(t);

    const same = JSON.parse(JSON.stringify(studio)) as typeof studio;
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev1,
          spec: same,
          summary: "nothing",
        }),
      ),
    ).toBe("INVALID_INPUT");

    const overlap = JSON.parse(JSON.stringify(studio)) as typeof studio;
    overlap.building.storeys[0]!.rooms[0]!.width = 7000;
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev1,
          spec: overlap,
          summary: "studio wider",
        }),
      ),
    ).toBe("INVALID_INPUT");

    const deeper = JSON.parse(JSON.stringify(studio)) as typeof studio;
    deeper.building.storeys[0]!.rooms[0]!.depth = 4500;
    const { jobId } = await alice.mutation(api.specifications.modifyBuilding, {
      projectId,
      baseRevisionId: rev1,
      spec: deeper,
      summary: "Studio depth 4500",
    });
    expect(jobId).toBeTruthy();
    const s = (await latestSpec(t, projectId)) as unknown as typeof studio & {
      requirements: string[];
    };
    expect(s.building.storeys[0]!.rooms[0]!.depth).toBe(4500);
    expect(s.requirements).toContain("Edited on the plan: Studio depth 4500");

    await completeBim(t);
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev1,
          spec: deeper,
          summary: "stale",
        }),
      ),
    ).toBe("INVALID_STATE");
    // The 3D canvas endpoint refuses building projects.
    expect(
      await errorCode(
        alice.mutation(api.specifications.applyCanvasEdits, {
          projectId,
          baseRevisionId: rev1,
          edits: [{ componentId: "x", op: "quantity", quantity: 1 }],
        }),
      ),
    ).toBe("INVALID_INPUT");
  });
});

describe("manual editing of free-form designs (Phase 10)", () => {
  it("makes a room building free-form, then edits it by hand; every gate still applies", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const bob = await signUp(t, "bob");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Studio",
      category: "architectural",
    });
    await alice.mutation(api.specifications.submitBuilding, { projectId, spec: studio });
    const rev1 = await completeBim(t);
    const v1 = parseBuildingSpecification(studio);
    if (!v1.ok) throw new Error("fixture");
    const form = buildingToForm(v1.spec);

    // Make free-form: 1.0 → 2.0 is accepted and queued as a rebuild.
    await alice.mutation(api.specifications.modifyBuilding, {
      projectId,
      baseRevisionId: rev1,
      spec: form,
      summary: "made free-form",
    });
    let spec = await latestSpec(t, projectId);
    expect(spec.schemaVersion).toBe("2.0");
    expect(JSON.stringify(spec.requirements)).toContain("Edited by hand: made free-form");
    const rev2 = await completeBim(t);

    // Same building again: refused. Stale base: refused. A viewer: refused. Invalid: refused.
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev2,
          spec: form,
          summary: "x",
        }),
      ),
    ).toBe("INVALID_INPUT");
    const taller = {
      ...form,
      building: {
        ...form.building,
        levels: form.building.levels.map((l) => ({ ...l, height: l.height + 0.5 })),
      },
    };
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev1,
          spec: taller,
          summary: "x",
        }),
      ),
    ).toBe("INVALID_STATE");
    await alice
      .mutation(api.sharing.invite, { projectId, username: "bob", role: "viewer" })
      .catch(() => undefined);
    expect(
      await errorCode(
        bob.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev2,
          spec: taller,
          summary: "x",
        }),
      ),
    ).not.toBe("no error");
    const broken = {
      ...form,
      building: { ...form.building, openings: [{ ...form.building.openings[0]!, host: "nope" }] },
    };
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev2,
          spec: broken,
          summary: "x",
        }),
      ),
    ).toBe("INVALID_INPUT");
    // A free-form building cannot go back to rooms.
    expect(
      await errorCode(
        alice.mutation(api.specifications.modifyBuilding, {
          projectId,
          baseRevisionId: rev2,
          spec: studio,
          summary: "x",
        }),
      ),
    ).toBe("INVALID_INPUT");

    // A valid hand edit queues exactly one build.
    await alice.mutation(api.specifications.modifyBuilding, {
      projectId,
      baseRevisionId: rev2,
      spec: taller,
      summary: "levels taller",
    });
    spec = await latestSpec(t, projectId);
    expect((spec.building as { levels: { height: number }[] }).levels[0]!.height).toBeCloseTo(
      form.building.levels[0]!.height + 0.5,
      9,
    );
    const jobs = await t.run(async (ctx) =>
      (await ctx.db.query("designJobs").collect()).filter((j) => j.status === "queued"),
    );
    expect(jobs).toHaveLength(1);
  });

  it("replaces a free-form part's steps through the canvas edit gate", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Knob",
      category: "mechanical",
    });
    const knob = {
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "Knob",
      units: "mm",
      components: [
        {
          id: "part",
          type: "form",
          name: "Knob",
          form: { operations: [{ op: "cylinder", base: [0, 0, 0], diameter: 20, height: 10 }] },
        },
      ],
    };
    await alice.mutation(api.specifications.submitSpec, { projectId, spec: knob });
    const rev1 = await completeCad(t);
    const ops = [
      { op: "cylinder", base: [0, 0, 0], diameter: 30, height: 10 },
      { op: "cylinder", base: [0, 0, -1], diameter: 6, height: 12, mode: "cut" },
    ];
    await alice.mutation(api.specifications.applyCanvasEdits, {
      projectId,
      baseRevisionId: rev1,
      edits: [{ componentId: "part", op: "form", operations: ops }],
    });
    const spec = await latestSpec(t, projectId);
    expect((spec.components as { form: { operations: unknown[] } }[])[0]!.form.operations).toEqual(
      ops,
    );
    expect(JSON.stringify(spec.requirements)).toContain("operations edited (2 steps)");
    // An invalid step (a first cut) never reaches the engine.
    const rev2 = await completeCad(t);
    expect(
      await errorCode(
        alice.mutation(api.specifications.applyCanvasEdits, {
          projectId,
          baseRevisionId: rev2,
          edits: [{ componentId: "part", op: "form", operations: [{ ...ops[1]! }] }],
        }),
      ),
    ).toBe("INVALID_INPUT");
  });
});
