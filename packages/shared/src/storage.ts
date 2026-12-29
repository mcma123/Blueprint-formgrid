import { AwsClient } from "aws4fetch";

/**
 * Object storage behind SIGNED, SHORT-LIVED URLs only (ADR-001, §21).
 *
 * Runs on WebCrypto, so the same code signs in Convex functions, the workers and the
 * browser-facing API. Three backends:
 * - `s3`: any S3-compatible store (SeaweedFS, R2...), SigV4 query presigning.
 * - `convex`: Convex file storage. HMAC-signed URLs served by the deployment's own HTTP
 *   routes (`convex/storageHttp.ts`) at `<CONVEX_SITE_URL>/storage/<key>`.
 * - `local`: development only. The same HMAC-signed URLs, served by `apps/api` from a
 *   local folder. Same contract, same expiry and scoping rules.
 */

export type StorageConfig =
  | { kind: "local"; baseUrl: string; secret: string }
  | {
      kind: "s3";
      endpoint: string;
      region: string;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
    };

export interface SignRequest {
  key: string;
  method: "GET" | "PUT" | "DELETE";
  expiresInSeconds: number;
  /** PUT: the only content type the upload may use (local backend enforces it). */
  contentType?: string;
  /** PUT: byte limit (local backend enforces it; S3 is checked after upload). */
  maxBytes?: number;
}

const KEY_PATTERN =
  /^projects\/[A-Za-z0-9_-]+\/(jobs|attachments)\/[A-Za-z0-9_-]+\/[A-Za-z0-9._-]{1,120}$/;

/** Only project-scoped keys can ever be signed (§8.2 project isolation). */
export function assertValidKey(key: string): void {
  if (!KEY_PATTERN.test(key) || key.includes("..")) {
    throw new Error(`refused storage key "${key}"`);
  }
}

/** Files a design job produced. The revision that adopts them is linked in the artifacts table. */
export function jobOutputKey(projectId: string, jobId: string, fileName: string): string {
  const key = `projects/${projectId}/jobs/${jobId}/${fileName}`;
  assertValidKey(key);
  return key;
}

export function attachmentKey(projectId: string, attachmentId: string, fileName: string): string {
  const safe =
    fileName
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/\.{2,}/g, ".")
      .replace(/^\.+/, "")
      .slice(-120) || "file";
  const key = `projects/${projectId}/attachments/${attachmentId}/${safe}`;
  assertValidKey(key);
  return key;
}

const enc = new TextEncoder();

async function hmacHex(secret: string, message: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(message)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

function localMessage(method: string, key: string, exp: string, ct: string, max: string): string {
  return [method, key, exp, ct, max].join("\n");
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface LocalGrant {
  method: "GET" | "PUT" | "DELETE";
  key: string;
  contentType: string | null;
  maxBytes: number | null;
}

/** Verify a local-backend signed URL. Returns the grant or a reason it is refused. */
export async function verifyLocalUrl(
  secret: string,
  method: string,
  key: string,
  query: URLSearchParams,
  nowMs = Date.now(),
): Promise<{ ok: true; grant: LocalGrant } | { ok: false; reason: string }> {
  if (method !== "GET" && method !== "PUT" && method !== "DELETE")
    return { ok: false, reason: "method" };
  try {
    assertValidKey(key);
  } catch {
    return { ok: false, reason: "key" };
  }
  const exp = query.get("exp") ?? "";
  const sig = query.get("sig") ?? "";
  const ct = query.get("ct") ?? "";
  const max = query.get("max") ?? "";
  if (!/^\d+$/.test(exp) || Number(exp) * 1000 < nowMs) return { ok: false, reason: "expired" };
  const expected = await hmacHex(secret, localMessage(method, key, exp, ct, max));
  if (!timingSafeEqualHex(expected, sig)) return { ok: false, reason: "signature" };
  return {
    ok: true,
    grant: { method, key, contentType: ct || null, maxBytes: max ? Number(max) : null },
  };
}

export interface ObjectSigner {
  sign(req: SignRequest): Promise<string>;
}

export function createSigner(cfg: StorageConfig, nowMs: () => number = Date.now): ObjectSigner {
  if (cfg.kind === "local") {
    return {
      async sign(req) {
        assertValidKey(req.key);
        const exp = String(Math.floor(nowMs() / 1000) + req.expiresInSeconds);
        const ct = req.contentType ?? "";
        const max = req.maxBytes !== undefined ? String(req.maxBytes) : "";
        const sig = await hmacHex(cfg.secret, localMessage(req.method, req.key, exp, ct, max));
        const q = new URLSearchParams({ exp, sig });
        if (ct) q.set("ct", ct);
        if (max) q.set("max", max);
        return `${cfg.baseUrl.replace(/\/$/, "")}/storage/${req.key}?${q.toString()}`;
      },
    };
  }
  const client = new AwsClient({
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
    service: "s3",
    region: cfg.region,
  });
  return {
    async sign(req) {
      assertValidKey(req.key);
      const url = new URL(`${cfg.endpoint.replace(/\/$/, "")}/${cfg.bucket}/${req.key}`);
      url.searchParams.set("X-Amz-Expires", String(req.expiresInSeconds));
      const signed = await client.sign(url.toString(), {
        method: req.method,
        aws: { signQuery: true },
      });
      return signed.url;
    },
  };
}

/** Read storage settings from an env map. Throws listing what is missing. */
export function storageConfigFromEnv(env: Record<string, string | undefined>): StorageConfig {
  const kind = env.STORAGE_BACKEND ?? "s3";
  const need = (k: string): string => {
    const v = env[k];
    if (!v) throw new Error(`storage: ${k} is not set`);
    return v;
  };
  if (kind === "local") {
    return {
      kind: "local",
      baseUrl: need("LOCAL_STORAGE_URL"),
      secret: need("STORAGE_SIGNING_SECRET"),
    };
  }
  if (kind === "convex") {
    // Same signed-URL protocol as `local`, served by Convex. Workers know only CONVEX_URL:
    // a Convex cloud deployment serves HTTP routes on the matching .convex.site host.
    const site =
      env.CONVEX_SITE_URL ??
      (env.CONVEX_URL && /\.convex\.cloud\/?$/.test(env.CONVEX_URL)
        ? env.CONVEX_URL.replace(/\.convex\.cloud\/?$/, ".convex.site")
        : undefined);
    if (!site) throw new Error("storage: CONVEX_SITE_URL is not set");
    return { kind: "local", baseUrl: site, secret: need("STORAGE_SIGNING_SECRET") };
  }
  if (kind !== "s3") throw new Error(`storage: unknown STORAGE_BACKEND "${kind}"`);
  return {
    kind: "s3",
    endpoint: need("S3_ENDPOINT"),
    region: env.S3_REGION ?? "us-east-1",
    bucket: need("S3_BUCKET"),
    accessKeyId: need("S3_ACCESS_KEY_ID"),
    secretAccessKey: need("S3_SECRET_ACCESS_KEY"),
  };
}
