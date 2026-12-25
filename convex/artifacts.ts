import { v } from "convex/values";
import { attachmentKey, attachmentTypeFor, MAX_ATTACHMENT_BYTES } from "@formgrid/shared";
import { internal } from "./_generated/api";
import { action, internalAction, internalMutation, internalQuery } from "./_generated/server";
import { appError, requireProject, requireProjectChild } from "./permissions";
import { DOWNLOAD_TTL_SECONDS, signer } from "./lib/storage";

/** Access check for actions (which have no db): returns the key only to the owner. */
export const accessibleArtifact = internalQuery({
  args: { artifactId: v.id("artifacts") },
  handler: async (ctx, { artifactId }) => {
    const { doc } = await requireProjectChild(ctx, artifactId, "view");
    return doc;
  },
});

/**
 * A short-lived signed download URL for one artifact the caller owns (§21). URLs expire
 * after SIGNED_URL_TTL_SECONDS (default 300 s) and name exactly one object.
 */
export const downloadUrl = action({
  args: { artifactId: v.id("artifacts") },
  handler: async (
    ctx,
    { artifactId },
  ): Promise<{ url: string; expiresInSeconds: number; fileName: string }> => {
    const a = await ctx.runQuery(internal.artifacts.accessibleArtifact, { artifactId });
    if (a.status !== "ready") throw appError("INVALID_STATE", "this file is not available");
    const url = await signer().sign({
      key: a.storageKey,
      method: "GET",
      expiresInSeconds: DOWNLOAD_TTL_SECONDS,
    });
    return { url, expiresInSeconds: DOWNLOAD_TTL_SECONDS, fileName: a.fileName };
  },
});

export const insertPendingAttachment = internalMutation({
  args: {
    projectId: v.id("projects"),
    fileName: v.string(),
    mimeType: v.string(),
    bytes: v.number(),
  },
  handler: async (ctx, a) => {
    const { user } = await requireProject(ctx, a.projectId, "edit");
    const id = await ctx.db.insert("artifacts", {
      projectId: a.projectId,
      ownerId: user._id,
      kind: "attachment",
      storageKey: "pending",
      status: "pending_upload",
      bytes: a.bytes,
      mimeType: a.mimeType,
      fileName: a.fileName.slice(-200),
      createdAt: Date.now(),
    });
    const storageKey = attachmentKey(a.projectId, id, a.fileName);
    await ctx.db.patch(id, { storageKey });
    return { artifactId: id, storageKey };
  },
});

/** Step 1 of an upload: check type and size, then hand out a signed PUT URL for one object. */
export const requestAttachmentUpload = action({
  args: {
    projectId: v.id("projects"),
    fileName: v.string(),
    mimeType: v.string(),
    bytes: v.number(),
  },
  handler: async (ctx, a): Promise<{ artifactId: string; uploadUrl: string }> => {
    const type = attachmentTypeFor(a.fileName, a.mimeType);
    if (!type)
      throw appError(
        "INVALID_INPUT",
        "this file type is not accepted (images, PDF, SVG, STEP, STL, GLB)",
      );
    if (!Number.isInteger(a.bytes) || a.bytes <= 0 || a.bytes > MAX_ATTACHMENT_BYTES) {
      throw appError(
        "INVALID_INPUT",
        `files must be between 1 byte and ${MAX_ATTACHMENT_BYTES / 1024 / 1024} MB`,
      );
    }
    const { artifactId, storageKey } = await ctx.runMutation(
      internal.artifacts.insertPendingAttachment,
      a,
    );
    const uploadUrl = await signer().sign({
      key: storageKey,
      method: "PUT",
      expiresInSeconds: 300,
      contentType: type.mime,
      maxBytes: a.bytes,
    });
    return { artifactId, uploadUrl };
  },
});

export const settleAttachment = internalMutation({
  args: {
    artifactId: v.id("artifacts"),
    ok: v.boolean(),
    reason: v.optional(v.string()),
    bytes: v.optional(v.number()),
  },
  handler: async (ctx, { artifactId, ok, reason, bytes }) => {
    await ctx.db.patch(
      artifactId,
      ok
        ? { status: "ready", ...(bytes !== undefined ? { bytes } : {}) }
        : { status: "rejected", rejectReason: reason ?? "rejected" },
    );
  },
});

/** Step 2: read the stored bytes back and verify size and magic number before accepting. */
export const confirmAttachment = action({
  args: { artifactId: v.id("artifacts") },
  handler: async (ctx, { artifactId }): Promise<{ ok: boolean; reason?: string }> => {
    const a = await ctx.runQuery(internal.artifacts.accessibleArtifact, { artifactId });
    if (a.kind !== "attachment" || a.status !== "pending_upload")
      throw appError("INVALID_STATE", "nothing to confirm");
    const type = attachmentTypeFor(a.fileName, a.mimeType);
    const url = await signer().sign({ key: a.storageKey, method: "GET", expiresInSeconds: 60 });
    const res = await fetch(url);
    let reason: string | undefined;
    let size = 0;
    if (!res.ok) reason = `upload not found (HTTP ${res.status})`;
    else {
      const buf = new Uint8Array(await res.arrayBuffer());
      size = buf.byteLength;
      if (size === 0 || size > MAX_ATTACHMENT_BYTES || size !== a.bytes)
        reason = "size does not match the declared size";
      else if (!type || !type.sniff(buf.subarray(0, 512)))
        reason = "file contents do not match its type";
    }
    await ctx.runMutation(internal.artifacts.settleAttachment, {
      artifactId,
      ok: reason === undefined,
      ...(reason ? { reason } : { bytes: size }),
    });
    if (reason) {
      await fetch(
        await signer().sign({ key: a.storageKey, method: "DELETE", expiresInSeconds: 60 }),
        { method: "DELETE" },
      ).catch(() => undefined);
    }
    return reason ? { ok: false, reason } : { ok: true };
  },
});

/** Deletes stored objects after their project was deleted. Best effort; failures are logged. */
export const purgeObjects = internalAction({
  args: { keys: v.array(v.string()) },
  handler: async (_ctx, { keys }) => {
    const s = signer();
    for (const key of keys) {
      if (key === "pending") continue;
      const res = await fetch(await s.sign({ key, method: "DELETE", expiresInSeconds: 60 }), {
        method: "DELETE",
      }).catch((e) => ({ ok: false, status: String(e) }) as const);
      if (!res.ok) console.warn(`purge failed for ${key}: ${res.status}`);
    }
  },
});
