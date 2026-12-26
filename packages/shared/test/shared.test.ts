import { describe, expect, it } from "vitest";
import {
  attachmentKey,
  attachmentTypeFor,
  canTransition,
  canonicalJson,
  createSigner,
  idempotencyKey,
  jobOutputKey,
  verifyLocalUrl,
  attachmentTypeForName,
} from "../src/index.js";

describe("storage keys", () => {
  it("are project scoped and refuse traversal", () => {
    expect(jobOutputKey("p1", "r1", "model.glb")).toBe("projects/p1/jobs/r1/model.glb");
    expect(() => jobOutputKey("p1", "r1", "../x")).toThrow();
    expect(() => jobOutputKey("../p1", "r1", "x")).toThrow();
    expect(attachmentKey("p1", "a1", "../../etc/pass wd.png")).toBe(
      "projects/p1/attachments/a1/_._etc_pass_wd.png",
    );
  });
});

describe("local signed URLs", () => {
  const secret = "test-secret-123";
  const signer = createSigner(
    { kind: "local", baseUrl: "http://localhost:3300/", secret },
    () => 1_000_000,
  );
  const parse = (u: string) => {
    const url = new URL(u);
    return { key: url.pathname.replace(/^\/storage\//, ""), q: url.searchParams };
  };

  it("round-trips and binds method, key, type and size", async () => {
    const u = await signer.sign({
      key: "projects/p/jobs/r/a.glb",
      method: "PUT",
      expiresInSeconds: 60,
      contentType: "model/gltf-binary",
      maxBytes: 100,
    });
    const { key, q } = parse(u);
    const ok = await verifyLocalUrl(secret, "PUT", key, q, 1_000_000);
    expect(ok).toMatchObject({
      ok: true,
      grant: { contentType: "model/gltf-binary", maxBytes: 100 },
    });
    expect((await verifyLocalUrl(secret, "GET", key, q, 1_000_000)).ok).toBe(false);
    expect((await verifyLocalUrl(secret, "PUT", "projects/p/jobs/r/b.glb", q, 1_000_000)).ok).toBe(
      false,
    );
    expect((await verifyLocalUrl("other", "PUT", key, q, 1_000_000)).ok).toBe(false);
    q.set("max", "999999");
    expect((await verifyLocalUrl(secret, "PUT", key, q, 1_000_000)).ok).toBe(false);
  });

  it("expires", async () => {
    const u = await signer.sign({
      key: "projects/p/jobs/r/a.glb",
      method: "GET",
      expiresInSeconds: 60,
    });
    const { key, q } = parse(u);
    expect(await verifyLocalUrl(secret, "GET", key, q, 1_000_000 + 61_000)).toEqual({
      ok: false,
      reason: "expired",
    });
  });
});

describe("s3 presigning", () => {
  it("produces a SigV4 query-signed URL for the project key", async () => {
    const s = createSigner({
      kind: "s3",
      endpoint: "http://localhost:8333",
      region: "us-east-1",
      bucket: "formgrid",
      accessKeyId: "AK",
      secretAccessKey: "SK",
    });
    const u = new URL(
      await s.sign({ key: "projects/p/jobs/r/a.step", method: "GET", expiresInSeconds: 300 }),
    );
    expect(u.pathname).toBe("/formgrid/projects/p/jobs/r/a.step");
    expect(u.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(u.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("jobs", () => {
  it("follows the lifecycle", () => {
    expect(canTransition("queued", "running")).toBe(true);
    expect(canTransition("completed", "running")).toBe(false);
    expect(canTransition("exporting", "completed")).toBe(true);
    expect(canTransition("queued", "completed")).toBe(false);
  });
  it("hashes equal requests equally regardless of key order", async () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    expect(await idempotencyKey({ a: 1, b: 2 })).toBe(await idempotencyKey({ b: 2, a: 1 }));
    expect(await idempotencyKey({ a: 1 })).not.toBe(await idempotencyKey({ a: 2 }));
  });
});

describe("uploads", () => {
  it("matches extension and declared mime together", () => {
    expect(attachmentTypeFor("ref.PNG", "image/png")?.kind).toBe("image");
    expect(attachmentTypeFor("ref.png", "image/jpeg")).toBeUndefined();
    expect(attachmentTypeFor("evil.exe", "application/octet-stream")).toBeUndefined();
  });
});

describe("Train mode upload types", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it("sniffs DXF, SVG and IFC by content", () => {
    expect(attachmentTypeForName("plan.dxf")!.sniff(enc("  0\nSECTION\n  2\nHEADER"))).toBe(true);
    expect(attachmentTypeForName("plan.dxf")!.sniff(enc("<html>"))).toBe(false);
    expect(
      attachmentTypeForName("plan.svg")!.sniff(enc('<?xml version="1.0"?>\n<svg xmlns="x">')),
    ).toBe(true);
    expect(attachmentTypeForName("plan.svg")!.sniff(enc("<html><svg>"))).toBe(false);
    expect(attachmentTypeForName("house.ifc")!.sniff(enc("ISO-10303-21;HEADER;"))).toBe(true);
  });
});

describe("import upload types (4.9.1)", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it("sniffs IGES and OBJ by content", () => {
    const iges = "FORMGRID IGES".padEnd(72, " ") + "S      1\n";
    expect(attachmentTypeForName("p.igs")!.sniff(enc(iges))).toBe(true);
    expect(attachmentTypeForName("p.igs")!.sniff(enc("<html>"))).toBe(false);
    expect(
      attachmentTypeForName("p.obj")!.sniff(
        enc("# made by x\no part\nv 0 0 0\nv 1 0 0\nf 1 2 3\n"),
      ),
    ).toBe(true);
    expect(attachmentTypeForName("p.obj")!.sniff(enc("<!doctype html><html>"))).toBe(false);
  });
});
