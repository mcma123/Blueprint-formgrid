import { createStorageServer, storageRootFromEnv } from "./storageServer.js";

/**
 * apps/api entry point. Phase 1 serves the development object store only; the typed
 * application API is Convex (functions in /convex). In production STORAGE_BACKEND=s3 and
 * this process is not deployed for storage.
 */
const secret = process.env.STORAGE_SIGNING_SECRET;
if (!secret || secret.length < 24) {
  console.error("STORAGE_SIGNING_SECRET must be set (at least 24 characters).");
  process.exit(1);
}
const port = Number(process.env.API_PORT ?? 3300);
const origins = (process.env.WEB_ORIGINS ?? "http://localhost:5173")
  .split(",")
  .map((s) => s.trim());
const root = storageRootFromEnv(process.env);
createStorageServer({ root, secret, allowedOrigins: origins }).listen(port, "127.0.0.1", () => {
  console.log(`formgrid dev storage on http://127.0.0.1:${port} (root ${root})`);
});
