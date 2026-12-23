import { createReadStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { verifyLocalUrl } from "@formgrid/shared";

/**
 * Development object store (STORAGE_BACKEND=local). Serves ONLY signed, unexpired URLs
 * produced by @formgrid/shared's local signer, for one key and one method each.
 * Production uses an S3-compatible store instead; nothing here is exposed there.
 */

export interface StorageServerOptions {
  root: string;
  secret: string;
  /** Origins allowed to fetch from the browser (the web app). */
  allowedOrigins: string[];
  /** Absolute ceiling regardless of what a URL allows. */
  hardMaxBytes?: number;
}

const MIME: Record<string, string> = {
  ".glb": "model/gltf-binary",
  ".step": "model/step",
  ".stp": "model/step",
  ".stl": "model/stl",
  ".sc": "application/octet-stream",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".dxf": "image/vnd.dxf",
};

function send(res: ServerResponse, status: number, body: object): void {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

export function createStorageServer(opts: StorageServerOptions): Server {
  const root = resolve(opts.root);
  const hardMax = opts.hardMaxBytes ?? 200 * 1024 * 1024;

  const cors = (req: IncomingMessage, res: ServerResponse) => {
    const origin = req.headers.origin;
    if (origin && opts.allowedOrigins.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("vary", "origin");
      res.setHeader("access-control-allow-methods", "GET, PUT, DELETE");
      res.setHeader("access-control-allow-headers", "content-type, range");
      res.setHeader("access-control-max-age", "600");
    }
  };

  return createServer(async (req, res) => {
    try {
      cors(req, res);
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "OPTIONS") {
        res.writeHead(204).end();
        return;
      }
      if (url.pathname === "/health") {
        send(res, 200, { ok: true, service: "formgrid-dev-storage" });
        return;
      }
      if (!url.pathname.startsWith("/storage/")) {
        send(res, 404, { code: "NOT_FOUND" });
        return;
      }
      const key = decodeURIComponent(url.pathname.slice("/storage/".length));
      const check = await verifyLocalUrl(opts.secret, req.method ?? "", key, url.searchParams);
      if (!check.ok) {
        send(res, 403, { code: "SIGNATURE_REJECTED", reason: check.reason });
        return;
      }
      const file = resolve(root, ...key.split("/"));
      if (!file.startsWith(root + sep)) {
        send(res, 403, { code: "SIGNATURE_REJECTED", reason: "path" });
        return;
      }

      if (req.method === "GET") {
        const st = await stat(file).catch(() => null);
        if (!st?.isFile()) {
          send(res, 404, { code: "NOT_FOUND" });
          return;
        }
        res.writeHead(200, {
          "content-type": MIME[extname(file).toLowerCase()] ?? "application/octet-stream",
          "content-length": String(st.size),
          "cache-control": "private, max-age=60",
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        });
        createReadStream(file).pipe(res);
        return;
      }

      if (req.method === "DELETE") {
        await rm(file, { force: true });
        res.writeHead(204).end();
        return;
      }

      // PUT
      const g = check.grant;
      const ct = (req.headers["content-type"] ?? "").split(";")[0]!.trim();
      if (g.contentType && ct !== g.contentType) {
        send(res, 415, { code: "CONTENT_TYPE_MISMATCH" });
        req.resume();
        return;
      }
      const limit = Math.min(g.maxBytes ?? hardMax, hardMax);
      const declared = Number(req.headers["content-length"] ?? "NaN");
      if (Number.isFinite(declared) && declared > limit) {
        send(res, 413, { code: "TOO_LARGE" });
        req.resume();
        return;
      }
      await mkdir(dirname(file), { recursive: true });
      const tmp = `${file}.${process.pid}.${Date.now()}.part`;
      const out = createWriteStream(tmp);
      let size = 0;
      let tooLarge = false;
      req.on("data", (chunk: Buffer) => {
        size += chunk.byteLength;
        if (size > limit && !tooLarge) {
          tooLarge = true;
          req.unpipe(out);
          out.destroy();
        }
      });
      req.pipe(out);
      await new Promise<void>((ok) => req.on("end", ok).on("error", ok));
      if (tooLarge) {
        await rm(tmp, { force: true });
        send(res, 413, { code: "TOO_LARGE" });
        return;
      }
      await new Promise<void>((ok, bad) => out.end(() => ok()).on("error", bad));
      await rename(tmp, file);
      send(res, 200, { ok: true, bytes: size });
    } catch (e) {
      if (!res.headersSent) send(res, 500, { code: "INTERNAL", message: String(e).slice(0, 200) });
      else res.end();
    }
  });
}

export function storageRootFromEnv(env: NodeJS.ProcessEnv): string {
  return resolve(env.LOCAL_STORAGE_DIR ?? join(process.cwd(), ".data", "storage"));
}
