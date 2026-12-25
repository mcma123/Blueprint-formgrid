import { v } from "convex/values";
import { bomToCsv, buildBom } from "@formgrid/file-export";
import { query } from "./_generated/server";
import { requireProjectChild } from "./permissions";

/**
 * Bill of materials of one revision (§5.7): generated on the server from the revision's
 * measurements and specification, so every caller gets the same rows and the same CSV.
 * Supplier fields are never filled here (they stay "not sourced").
 */
export const forRevision = query({
  args: { revisionId: v.id("designRevisions") },
  handler: async (ctx, { revisionId }) => {
    const { doc: rev } = await requireProjectChild(ctx, revisionId);
    const spec = await ctx.db.get(rev.specificationId);
    const bom = buildBom({
      number: rev.number,
      measured: rev.measured,
      inspection: rev.inspection ?? null,
      specification: spec ? { spec: spec.spec } : null,
      building: rev.building ?? null,
    });
    return { bom, csv: bomToCsv(bom) };
  },
});
