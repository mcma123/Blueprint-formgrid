/**
 * Static server for the built web app on Nixpacks (no nginx there). Same behaviour as
 * infrastructure/docker/nginx.conf: SPA fallback to index.html, /healthz, immutable /assets/,
 * security headers. No dependencies; listens on PORT (default 8080).
 */
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";

const root = resolve(process.env.WEB_DIST ?? "apps/web/dist");
const port = Number(process.env.PORT ?? 8080);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".glb": "model/gltf-binary",
  ".wasm": "application/wasm",
  ".txt": "text/plain; charset=utf-8",
};
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "SAMEORIGIN",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

async function fileAt(p) {
  try {
    const s = await stat(p);
    return s.isFile() ? s : null;
  } catch {
    return null;
  }
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/healthz") {
    res.writeHead(200, { "Content-Type": "text/plain", ...SECURITY }).end("ok\n");
    return;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, SECURITY).end();
    return;
  }
  let rel;
  try {
    rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  } catch {
    res.writeHead(400, SECURITY).end();
    return;
  }
  let path = join(root, rel);
  // Never serve anything outside the build folder.
  if (path !== root && !path.startsWith(root + sep)) {
    res.writeHead(404, SECURITY).end();
    return;
  }
  let info = rel ? await fileAt(path) : null;
  const asset = url.pathname.startsWith("/assets/");
  if (!info) {
    if (asset || extname(rel)) {
      res.writeHead(404, SECURITY).end();
      return;
    }
    path = join(root, "index.html"); // client-side route
    info = await fileAt(path);
    if (!info) {
      res.writeHead(500, SECURITY).end("web app not built\n");
      return;
    }
  }
  res.writeHead(200, {
    "Content-Type": TYPES[extname(path).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": asset ? "public, max-age=31536000, immutable" : "no-cache",
    ...SECURITY,
  });
  if (req.method === "HEAD") res.end();
  else createReadStream(path).pipe(res);
}).listen(port, "0.0.0.0", () => console.log(`web: serving ${root} on :${port}`));
