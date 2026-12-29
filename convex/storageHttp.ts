import { verifyLocalUrl } from "@formgrid/shared";
import { v } from "convex/values";
import { httpAction, internalMutation, internalQuery, env } from "./_generated/server";
import { internal } from "./_generated/api";

/**
 * Object storage in Convex (STORAGE_BACKEND=convex). Serves ONLY signed, unexpired URLs from
 * @formgrid/shared's HMAC signer, for one key and one method each: the same contract as the
 * development server in apps/api. Files live in Convex file storage; `storedObjects` maps
 * each project-scoped key to its file.
 */

/** HTTP actions have 64 MiB of memory and buffer the upload: keep well under it. */
const HARD_MAX_BYTES = 40 * 1024 * 1024;

const MIME: Record<string, string> = {
  glb: "model/gltf-binary",
  step: "model/step",
  stp: "model/step",
  stl: "model/stl",
  ifc: "application/x-step",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  pdf: "application/pdf",
  svg: "image/svg+xml",
  dxf: "image/vnd.dxf",
  json: "application/json",
};

// Signed URLs are bearer links without cookies, so any origin may use them.
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, PUT, DELETE",
  "access-control-allow-headers": "content-type, range",
  "access-control-max-age": "600",
};

function json(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...CORS },
  });
}

export const lookup = internalQuery({
  args: { key: v.string() },
  handler: async (ctx, { key }) =>
    await ctx.db
      .query("storedObjects")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique(),
});

export const record = internalMutation({
  args: {
    key: v.string(),
    storageId: v.id("_storage"),
    contentType: v.string(),
    bytes: v.number(),
  },
  handler: async (ctx, a) => {
    const old = await ctx.db
      .query("storedObjects")
      .withIndex("by_key", (q) => q.eq("key", a.key))
      .unique();
    if (old) {
      await ctx.storage.delete(old.storageId);
      await ctx.db.patch(old._id, { ...a, updatedAt: Date.now() });
    } else await ctx.db.insert("storedObjects", { ...a, updatedAt: Date.now() });
  },
});

export const remove = internalMutation({
  args: { key: v.string() },
  handler: async (ctx, { key }) => {
    const old = await ctx.db
      .query("storedObjects")
      .withIndex("by_key", (q) => q.eq("key", key))
      .unique();
    if (!old) return;
    await ctx.storage.delete(old.storageId);
    await ctx.db.delete(old._id);
  },
});

export const preflight = httpAction(async () => new Response(null, { status: 204, headers: CORS }));

export const serve = httpAction(async (ctx, req) => {
  const secret = env.STORAGE_SIGNING_SECRET;
  if ((env.STORAGE_BACKEND ?? "s3") !== "convex" || !secret)
    return json(404, { code: "NOT_FOUND" });
  const url = new URL(req.url);
  const key = decodeURIComponent(url.pathname.replace(/^\/storage\//, ""));
  const check = await verifyLocalUrl(secret, req.method, key, url.searchParams);
  if (!check.ok) return json(403, { code: "SIGNATURE_REJECTED", reason: check.reason });

  if (req.method === "GET") {
    const obj = await ctx.runQuery(internal.storageHttp.lookup, { key });
    const blob = obj ? await ctx.storage.get(obj.storageId) : null;
    if (!obj || !blob) return json(404, { code: "NOT_FOUND" });
    const ext = key.split(".").pop()?.toLowerCase() ?? "";
    return new Response(blob, {
      status: 200,
      headers: {
        "content-type": MIME[ext] ?? obj.contentType ?? "application/octet-stream",
        "content-length": String(obj.bytes),
        "cache-control": "private, max-age=60",
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
        ...CORS,
      },
    });
  }

  if (req.method === "DELETE") {
    await ctx.runMutation(internal.storageHttp.remove, { key });
    return new Response(null, { status: 204, headers: CORS });
  }

  // PUT
  const g = check.grant;
  const ct = (req.headers.get("content-type") ?? "").split(";")[0]!.trim();
  if (g.contentType && ct !== g.contentType) return json(415, { code: "CONTENT_TYPE_MISMATCH" });
  const limit = Math.min(g.maxBytes ?? HARD_MAX_BYTES, HARD_MAX_BYTES);
  const declared = Number(req.headers.get("content-length") ?? "NaN");
  if (Number.isFinite(declared) && declared > limit) return json(413, { code: "TOO_LARGE" });
  const body = await req.arrayBuffer();
  if (body.byteLength > limit) return json(413, { code: "TOO_LARGE" });
  const contentType = ct || "application/octet-stream";
  const storageId = await ctx.storage.store(new Blob([body], { type: contentType }));
  await ctx.runMutation(internal.storageHttp.record, {
    key,
    storageId,
    contentType,
    bytes: body.byteLength,
  });
  return json(200, { ok: true, bytes: body.byteLength });
});
