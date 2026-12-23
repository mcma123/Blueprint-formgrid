import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSigner } from "@formgrid/shared";
import { createStorageServer } from "../src/index.js";

const secret = "s".repeat(32);
let base = "";
let root = "";
let close: () => void = () => undefined;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "fg-storage-"));
  const server = createStorageServer({ root, secret, allowedOrigins: ["http://localhost:5173"] });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
});
afterAll(async () => {
  close();
  await rm(root, { recursive: true, force: true });
});

const key = "projects/p1/jobs/j1/model.glb";

describe("dev storage server", () => {
  it("accepts a signed PUT and serves a signed GET", async () => {
    const s = createSigner({ kind: "local", baseUrl: base, secret });
    const put = await fetch(
      await s.sign({
        key,
        method: "PUT",
        expiresInSeconds: 60,
        contentType: "model/gltf-binary",
        maxBytes: 4,
      }),
      {
        method: "PUT",
        headers: { "content-type": "model/gltf-binary" },
        body: "glTF",
      },
    );
    expect(put.status).toBe(200);
    const get = await fetch(await s.sign({ key, method: "GET", expiresInSeconds: 60 }), {
      headers: { origin: "http://localhost:5173" },
    });
    expect(get.status).toBe(200);
    expect(await get.text()).toBe("glTF");
    expect(get.headers.get("access-control-allow-origin")).toBe("http://localhost:5173");
  });

  it("rejects unsigned, tampered, wrong-method and foreign-origin-agnostic requests", async () => {
    const s = createSigner({ kind: "local", baseUrl: base, secret });
    expect((await fetch(`${base}/storage/${key}`)).status).toBe(403);
    const url = new URL(await s.sign({ key, method: "GET", expiresInSeconds: 60 }));
    url.pathname = "/storage/projects/p2/jobs/j1/model.glb";
    expect((await fetch(url)).status).toBe(403);
    expect(
      (
        await fetch(await s.sign({ key, method: "GET", expiresInSeconds: 60 }), {
          method: "DELETE",
        })
      ).status,
    ).toBe(403);
    const other = createSigner({ kind: "local", baseUrl: base, secret: "x".repeat(32) });
    expect(
      (await fetch(await other.sign({ key, method: "GET", expiresInSeconds: 60 }))).status,
    ).toBe(403);
  });

  it("enforces content type and size limits on upload", async () => {
    const s = createSigner({ kind: "local", baseUrl: base, secret });
    const k = "projects/p1/attachments/a1/ref.png";
    const wrongType = await fetch(
      await s.sign({
        key: k,
        method: "PUT",
        expiresInSeconds: 60,
        contentType: "image/png",
        maxBytes: 10,
      }),
      {
        method: "PUT",
        headers: { "content-type": "text/html" },
        body: "<script>",
      },
    );
    expect(wrongType.status).toBe(415);
    const tooBig = await fetch(
      await s.sign({
        key: k,
        method: "PUT",
        expiresInSeconds: 60,
        contentType: "image/png",
        maxBytes: 10,
      }),
      {
        method: "PUT",
        headers: { "content-type": "image/png" },
        body: "x".repeat(100),
      },
    );
    expect(tooBig.status).toBe(413);
    expect(
      (await fetch(await s.sign({ key: k, method: "GET", expiresInSeconds: 60 }))).status,
    ).toBe(404);
  });
});
