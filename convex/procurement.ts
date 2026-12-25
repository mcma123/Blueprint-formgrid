import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { appError, requireProject } from "./permissions";

/**
 * Procurement (§5.7, §11.6, Phase 4): supplier listings a person checked. Nothing here is
 * generated: every listing needs an http(s) source URL and records who verified it and when.
 * Prices and availability are shown with that date, never as "current" beyond it.
 */
export const listForProject = query({
  args: { projectId: v.id("projects") },
  handler: async (ctx, { projectId }) => {
    await requireProject(ctx, projectId, "view");
    return ctx.db
      .query("partListings")
      .withIndex("by_project", (q) => q.eq("projectId", projectId))
      .collect();
  },
});

export const addListing = mutation({
  args: {
    projectId: v.id("projects"),
    componentKey: v.string(),
    supplier: v.string(),
    sourceUrl: v.string(),
    manufacturer: v.optional(v.string()),
    mpn: v.optional(v.string()),
    price: v.optional(v.number()),
    currency: v.optional(v.string()),
    availability: v.optional(v.string()),
  },
  handler: async (ctx, a) => {
    const { user } = await requireProject(ctx, a.projectId, "edit");
    let url: URL;
    try {
      url = new URL(a.sourceUrl);
    } catch {
      throw appError("INVALID_INPUT", "the source URL is not a valid URL");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
      throw appError("INVALID_INPUT", "the source URL must be http(s)");
    if (!a.supplier.trim() || a.supplier.length > 120)
      throw appError("INVALID_INPUT", "a supplier name is required");
    if (!a.componentKey.trim() || a.componentKey.length > 120)
      throw appError("INVALID_INPUT", "which component is this for?");
    if (a.price !== undefined && (!Number.isFinite(a.price) || a.price < 0))
      throw appError("INVALID_INPUT", "price must be zero or more");
    if (a.price !== undefined && !a.currency)
      throw appError("INVALID_INPUT", "a price needs a currency");
    if (a.currency !== undefined && !/^[A-Z]{3}$/.test(a.currency))
      throw appError("INVALID_INPUT", "currency must be an ISO 4217 code such as EUR or ZAR");
    const text = (s?: string) => (s?.trim() ? s.trim().slice(0, 200) : undefined);
    return ctx.db.insert("partListings", {
      projectId: a.projectId,
      componentKey: a.componentKey.trim(),
      supplier: a.supplier.trim(),
      sourceUrl: url.toString(),
      ...(text(a.manufacturer) ? { manufacturer: text(a.manufacturer)! } : {}),
      ...(text(a.mpn) ? { mpn: text(a.mpn)! } : {}),
      ...(a.price !== undefined ? { price: a.price } : {}),
      ...(a.currency ? { currency: a.currency } : {}),
      ...(text(a.availability) ? { availability: text(a.availability)! } : {}),
      verifiedAt: Date.now(),
      verifiedBy: user._id,
    });
  },
});

export const removeListing = mutation({
  args: { listingId: v.id("partListings") },
  handler: async (ctx, { listingId }) => {
    const l = await ctx.db.get(listingId);
    if (!l) throw appError("NOT_FOUND", "listing not found");
    await requireProject(ctx, l.projectId, "edit");
    await ctx.db.delete(listingId);
  },
});
