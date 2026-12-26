/** Phase 4 (4.9.1): importing an attachment as a part, and the same-project source rule. */
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { setup, signUp } from "./setup";

type T = ReturnType<typeof setup>;
async function errorCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as { data?: { code?: string } }).data?.code ?? String(e);
  }
  return "no error";
}
async function attachment(t: T, projectId: Id<"projects">, fileName: string) {
  return t.run(async (ctx) => {
    const p = (await ctx.db.get(projectId))!;
    const id = await ctx.db.insert("artifacts", {
      projectId,
      ownerId: p.ownerId,
      kind: "attachment",
      storageKey: `projects/${projectId}/attachments/x/${fileName}`,
      status: "ready",
      bytes: 100,
      mimeType: "application/octet-stream",
      fileName,
      createdAt: Date.now(),
    });
    return { id, key: `projects/${projectId}/attachments/x/${fileName}` };
  });
}

describe("import as part (4.9.1)", () => {
  it("queues a CAD job whose specification points at the attachment", async () => {
    const t = setup();
    const u = await signUp(t, "importer");
    const projectId = await u.mutation(api.projects.create, {
      name: "Imports",
      category: "mechanical",
    });
    const step = await attachment(t, projectId, "bracket.step");
    const { jobId } = await u.mutation(api.imports.fromAttachment, {
      projectId,
      artifactId: step.id,
    });
    const spec = await t.run(async (ctx) => {
      const j = (await ctx.db.get(jobId))!;
      expect(j.engine).toBe("solidcraft");
      return (await ctx.db.get(j.specificationId))!.spec as {
        components: { type: string; source: { format: string; storageKey: string } }[];
      };
    });
    expect(spec.components[0]).toMatchObject({
      type: "imported",
      source: { format: "step", storageKey: step.key },
    });

    const dxf = await attachment(t, projectId, "outline.dxf");
    expect(
      await errorCode(u.mutation(api.imports.fromAttachment, { projectId, artifactId: dxf.id })),
    ).toBe("INVALID_INPUT");
    await u.mutation(api.imports.fromAttachment, { projectId, artifactId: dxf.id, thickness: 5 });
    const pdf = await attachment(t, projectId, "notes.pdf");
    expect(
      await errorCode(u.mutation(api.imports.fromAttachment, { projectId, artifactId: pdf.id })),
    ).toBe("INVALID_INPUT");
  });

  it("refuses buildings, other projects' files, and specifications that point elsewhere", async () => {
    const t = setup();
    const u = await signUp(t, "importer2");
    const house = await u.mutation(api.projects.create, {
      name: "House",
      category: "architectural",
    });
    const hstep = await attachment(t, house, "x.step");
    expect(
      await errorCode(
        u.mutation(api.imports.fromAttachment, { projectId: house, artifactId: hstep.id }),
      ),
    ).toBe("INVALID_INPUT");

    const a = await u.mutation(api.projects.create, { name: "A", category: "mechanical" });
    const b = await u.mutation(api.projects.create, { name: "B", category: "mechanical" });
    const fromB = await attachment(t, b, "secret.step");
    expect(
      await errorCode(
        u.mutation(api.imports.fromAttachment, { projectId: a, artifactId: fromB.id }),
      ),
    ).toBe("INVALID_INPUT");
    // A hand-written specification cannot point project A's build at project B's file.
    const spec = {
      schemaVersion: "1.0",
      projectType: "mechanical",
      name: "x",
      units: "mm",
      components: [
        {
          id: "part",
          type: "imported",
          source: {
            format: "step",
            artifactId: fromB.id,
            storageKey: fromB.key,
            fileName: "secret.step",
          },
        },
      ],
    };
    expect(await errorCode(u.mutation(api.specifications.submitSpec, { projectId: a, spec }))).toBe(
      "INVALID_INPUT",
    );
  });
});
