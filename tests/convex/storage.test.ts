import { afterEach, describe, expect, it } from "vitest";
import { createSigner, storageConfigFromEnv } from "@formgrid/shared";
import { setup } from "./setup";

const SECRET = "test-storage-signing-secret-0123456789";
const KEY = "projects/p1/jobs/j1/model.glb";

function convexSigner() {
  process.env.STORAGE_BACKEND = "convex";
  process.env.STORAGE_SIGNING_SECRET = SECRET;
  return createSigner(
    storageConfigFromEnv({
      STORAGE_BACKEND: "convex",
      STORAGE_SIGNING_SECRET: SECRET,
      CONVEX_SITE_URL: "http://127.0.0.1:3211",
    }),
  );
}

/** convex-test routes by path: strip the origin from a signed URL. */
const path = (u: string) => u.slice(new URL(u).origin.length);

afterEach(() => {
  delete process.env.STORAGE_BACKEND;
  delete process.env.STORAGE_SIGNING_SECRET;
});

describe("Convex object storage (STORAGE_BACKEND=convex)", () => {
  it("derives the site URL from a Convex cloud URL", () => {
    const cfg = storageConfigFromEnv({
      STORAGE_BACKEND: "convex",
      STORAGE_SIGNING_SECRET: SECRET,
      CONVEX_URL: "https://cheery-possum-752.convex.cloud",
    });
    expect(cfg).toMatchObject({ kind: "local", baseUrl: "https://cheery-possum-752.convex.site" });
    expect(() =>
      storageConfigFromEnv({ STORAGE_BACKEND: "convex", STORAGE_SIGNING_SECRET: SECRET }),
    ).toThrow(/CONVEX_SITE_URL/);
  });

  it("stores, serves, replaces and deletes through signed URLs only", async () => {
    const t = setup();
    const s = convexSigner();
    const bytes = new Uint8Array([103, 108, 84, 70, 2, 0, 0, 0]);

    const put = await s.sign({
      key: KEY,
      method: "PUT",
      expiresInSeconds: 60,
      contentType: "model/gltf-binary",
      maxBytes: 8,
    });
    let r = await t.fetch(path(put), {
      method: "PUT",
      headers: { "content-type": "model/gltf-binary" },
      body: bytes,
    });
    expect(r.status).toBe(200);

    const get = await s.sign({ key: KEY, method: "GET", expiresInSeconds: 60 });
    r = await t.fetch(path(get));
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toBe("model/gltf-binary");
    expect(new Uint8Array(await r.arrayBuffer())).toEqual(bytes);

    // A GET link cannot upload, a tampered link is refused, wrong type and oversize are refused.
    r = await t.fetch(path(get), {
      method: "PUT",
      headers: { "content-type": "model/gltf-binary" },
      body: bytes,
    });
    expect(r.status).toBe(403);
    r = await t.fetch(path(get).replace("model.glb", "other.glb"));
    expect(r.status).toBe(403);
    r = await t.fetch(path(put), {
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body: bytes,
    });
    expect(r.status).toBe(415);
    r = await t.fetch(path(put), {
      method: "PUT",
      headers: { "content-type": "model/gltf-binary" },
      body: new Uint8Array(9),
    });
    expect(r.status).toBe(413);

    // Re-uploading replaces the old file instead of leaking it.
    r = await t.fetch(path(put), {
      method: "PUT",
      headers: { "content-type": "model/gltf-binary" },
      body: new Uint8Array(4),
    });
    expect(r.status).toBe(200);
    const rows = await t.run(async (ctx) => await ctx.db.query("storedObjects").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.bytes).toBe(4);

    const del = await s.sign({ key: KEY, method: "DELETE", expiresInSeconds: 60 });
    r = await t.fetch(path(del), { method: "DELETE" });
    expect(r.status).toBe(204);
    r = await t.fetch(path(get));
    expect(r.status).toBe(404);
  });

  it("is off unless the deployment uses the convex backend", async () => {
    const t = setup();
    const s = convexSigner();
    const get = await s.sign({ key: KEY, method: "GET", expiresInSeconds: 60 });
    process.env.STORAGE_BACKEND = "s3";
    const r = await t.fetch(path(get));
    expect(r.status).toBe(404);
  });
});
