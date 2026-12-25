/** Phase 4 backend: assemblies, components per revision, procurement listings, docs, graph. */
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import { setup, signUp, WORKER_SECRET } from "./setup";

async function errorCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e);
  }
  return "no error";
}

const spec = {
  schemaVersion: "1.0",
  projectType: "mechanical",
  name: "Post on plate",
  units: "mm",
  requirements: [{ id: "r1", text: "a post on a plate", kind: "functional", source: "user" }],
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

describe("assemblies and procurement (Phase 4)", () => {
  it("stores an assembly revision with components, relationships, impact, docs and graph", async () => {
    const t = setup();
    const alice = await signUp(t, "alice");
    const projectId = await alice.mutation(api.projects.create, {
      name: "Rig",
      category: "mechanical",
    });
    await alice.mutation(api.specifications.submitSpec, { projectId, spec });
    const claim = (await t.mutation(api.worker.claimJob, {
      secret: WORKER_SECRET,
      workerId: "cad-1",
    }))!;
    expect(claim.type).toBe("cad_generate");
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
      assembly: {
        parts: [
          {
            id: "plate",
            name: "Base plate",
            bodyName: "Base plate",
            quantity: 1,
            bboxMin: [0, 0, 0],
            bboxMax: [100, 60, 10],
            volumeMm3: 60000,
          },
          {
            id: "post",
            name: "Post",
            bodyName: "Post",
            quantity: 2,
            bboxMin: [40, 20, 10],
            bboxMax: [60, 40, 60],
            volumeMm3: 15708,
          },
        ],
        interferences: [],
        pairsChecked: 1,
      },
      measured: { volumeMm3: 75708, bboxMin: [0, 0, 0], bboxMax: [100, 60, 60], bodyCount: 2 },
      validation: {
        status: "geometry_validated",
        findings: [{ check: "componentInterference", severity: "info", message: "none" }],
      },
      files: [
        {
          kind: "native",
          storageKey: `${base}/design.sc`,
          bytes: 100,
          sha256: "a".repeat(64),
          mimeType: "application/octet-stream",
          fileName: "design.sc",
        },
      ],
    });
    const rev = await alice.query(api.revisions.get, { revisionId });
    expect(rev.assembly?.parts).toHaveLength(2);
    const rows = await t.run((ctx) =>
      ctx.db
        .query("components")
        .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
        .collect(),
    );
    expect(rows.map((r) => r.componentId).sort()).toEqual(["plate", "post"]);
    expect(await alice.query(api.bom.impact, { revisionId, changed: ["plate"] })).toEqual([
      { id: "post", via: ["plate", "post"] },
    ]);
    const doc = await alice.query(api.bom.document, { revisionId });
    expect(doc).toContain("Place 2 × Post at [40, 20, 10] mm.");
    expect(doc).toContain("- a post on a plate");
    const { cypher } = await alice.query(api.bom.graph, { revisionId });
    expect(cypher).toContain(":DEPENDS_ON]->(b);");

    // Procurement: cited listings only.
    expect(
      await errorCode(
        alice.mutation(api.procurement.addListing, {
          projectId,
          componentKey: "post",
          supplier: "X",
          sourceUrl: "javascript:alert(1)",
        }),
      ),
    ).toBe("INVALID_INPUT");
    expect(
      await errorCode(
        alice.mutation(api.procurement.addListing, {
          projectId,
          componentKey: "post",
          supplier: "X",
          sourceUrl: "https://x.example",
          price: 3,
        }),
      ),
    ).toBe("INVALID_INPUT");
    expect(
      await errorCode(
        alice.mutation(api.procurement.addListing, {
          projectId,
          componentKey: "post",
          supplier: "X",
          sourceUrl: "https://x.example",
          price: 3,
          currency: "euro",
        }),
      ),
    ).toBe("INVALID_INPUT");
    await alice.mutation(api.procurement.addListing, {
      projectId,
      componentKey: "post",
      supplier: "Example Metals",
      sourceUrl: "https://shop.example/post",
      price: 4.2,
      currency: "EUR",
      availability: "in stock",
    });
    const bom = await alice.query(api.bom.forRevision, { revisionId });
    const post = bom.bom.rows.find((r) => r.componentId === "post")!;
    expect(post.supplier).toMatchObject({ value: "Example Metals", source: "verified" });
    expect(post.supplier.note).toContain("alice");
    expect(bom.bom.rows.find((r) => r.componentId === "plate")!.supplier.source).toBe(
      "not_sourced",
    );

    // Restore copies the components; isolation holds.
    const bob = await signUp(t, "bob");
    expect(await errorCode(bob.query(api.bom.document, { revisionId }))).toBe("NOT_FOUND");
    expect(await errorCode(bob.query(api.procurement.listForProject, { projectId }))).toBe(
      "NOT_FOUND",
    );
    expect(
      await errorCode(
        bob.mutation(api.procurement.addListing, {
          projectId,
          componentKey: "post",
          supplier: "Y",
          sourceUrl: "https://y.example",
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});
