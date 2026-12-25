import { v } from "convex/values";
import { changeImpact } from "@formgrid/design-schema";
import {
  bomToCsv,
  buildBom,
  projectDocument,
  revisionGraph,
  toCypher,
  type VerifiedListing,
} from "@formgrid/file-export";
import { components } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { query, type QueryCtx } from "./_generated/server";
import { requireProjectChild } from "./permissions";

async function load(ctx: QueryCtx, revisionId: Doc<"designRevisions">["_id"]) {
  const { doc: rev, project } = await requireProjectChild(ctx, revisionId, "view");
  const spec = await ctx.db.get(rev.specificationId);
  const rows = await ctx.db
    .query("partListings")
    .withIndex("by_project", (q) => q.eq("projectId", project._id))
    .collect();
  const listings: VerifiedListing[] = [];
  for (const l of rows) {
    const who = await ctx.runQuery(components.authUsername.public.getUsername, {
      userId: l.verifiedBy,
    });
    listings.push({
      componentKey: l.componentKey,
      supplier: l.supplier,
      sourceUrl: l.sourceUrl,
      manufacturer: l.manufacturer,
      mpn: l.mpn,
      price: l.price,
      currency: l.currency,
      availability: l.availability,
      verifiedAt: l.verifiedAt,
      verifiedBy: who ?? "a project member",
    });
  }
  const bom = buildBom(
    {
      number: rev.number,
      measured: rev.measured,
      inspection: rev.inspection ?? null,
      specification: spec ? { spec: spec.spec } : null,
      building: rev.building ?? null,
      assembly: rev.assembly ?? null,
    },
    listings,
  );
  return { rev, project, spec: (spec?.spec ?? {}) as Record<string, unknown>, bom };
}

/**
 * Bill of materials of one revision (§5.7), generated on the server from the revision's
 * measurements and specification; supplier fields only from verified, cited listings.
 */
export const forRevision = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { bom } = await load(ctx, revisionId);
    return { bom, csv: bomToCsv(bom) };
  },
});

type Spec = {
  requirements?: ({ text: string; id?: string } | string)[];
  assumptions?: ({ text: string } | string)[];
  components?: { id: string; name?: string; type: string }[];
  relationships?: { type: string; source: string; target: string }[];
};
const texts = (xs: ({ text: string } | string)[] | undefined) =>
  (xs ?? []).map((x) => (typeof x === "string" ? x : x.text));

/** Project documentation (§11.7) of one revision, as Markdown. */
export const document = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { rev, project, spec, bom } = await load(ctx, revisionId);
    const s = spec as Spec;
    const report = await ctx.db
      .query("validationReports")
      .withIndex("by_revision", (q) => q.eq("revisionId", revisionId))
      .first();
    return projectDocument({
      projectName: project.name,
      revisionNumber: rev.number,
      engineVersion: rev.engineVersion,
      validationStatus: rev.validationStatus,
      findings: report?.findings ?? [],
      requirements: texts(s.requirements),
      assumptions: texts(s.assumptions),
      bom,
      assemblyParts: rev.assembly?.parts,
      rooms: rev.building?.spaces.map((x) => ({
        name: x.name,
        storey: x.storey,
        netAreaM2: x.netAreaM2,
      })),
    });
  },
});

/** Change impact (4.7.1): parts that depend on the given parts, through the spec's relationships. */
export const impact = query({
  args: { revisionId: v.id("designRevisions"), changed: v.array(v.string()) },
  handler: async (ctx, { revisionId, changed }) => {
    const { spec } = await load(ctx, revisionId);
    const s = spec as Spec;
    return changeImpact(
      { components: s.components ?? [], relationships: s.relationships ?? [] },
      changed,
    );
  },
});

/** Knowledge-graph export (§16, optional): nodes, relationships and idempotent Cypher. */
export const graph = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { rev, project, spec } = await load(ctx, revisionId);
    const s = spec as Spec;
    const g = revisionGraph({
      projectId: project._id,
      projectName: project.name,
      revisionId: rev._id,
      revisionNumber: rev.number,
      validationStatus: rev.validationStatus,
      components: rev.assembly
        ? rev.assembly.parts.map((p) => ({
            id: p.id,
            name: p.name,
            type: s.components?.find((c) => c.id === p.id)?.type ?? "part",
            material: p.material,
          }))
        : (s.components ?? []).map((c) => ({
            id: c.id,
            name: c.name ?? c.id,
            type: c.type,
            material: rev.inspection?.material,
          })),
      relationships: s.relationships ?? [],
      requirements: (s.requirements ?? []).map((r, i) =>
        typeof r === "string"
          ? { id: `r${i + 1}`, text: r }
          : { id: r.id ?? `r${i + 1}`, text: r.text },
      ),
      ...(rev.building
        ? {
            building: {
              storeys: rev.building.storeys,
              rooms: rev.building.spaces.map((x) => ({
                id: x.specId,
                name: x.name,
                storey: x.storey,
                netAreaM2: x.netAreaM2,
              })),
              walls: rev.building.elements
                .filter((e) => e.ifcClass === "IfcWall")
                .map((e) => ({ name: e.name, storey: e.storey, material: e.material })),
            },
          }
        : {}),
    });
    return { graph: g, cypher: toCypher(g) };
  },
});
