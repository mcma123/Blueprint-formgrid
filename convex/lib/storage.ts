import { createSigner, storageConfigFromEnv, type ObjectSigner } from "@formgrid/shared";
import { appError } from "../permissions";
import { env } from "../_generated/server";

export const DOWNLOAD_TTL_SECONDS = (() => {
  const n = Number(env.SIGNED_URL_TTL_SECONDS ?? "300");
  return Number.isFinite(n) && n > 0 && n <= 3600 ? n : 300;
})();

export function signer(): ObjectSigner {
  try {
    return createSigner(
      // `env` is a typed accessor, not a plain object: read each key explicitly.
      storageConfigFromEnv({
        STORAGE_BACKEND: env.STORAGE_BACKEND,
        LOCAL_STORAGE_URL: env.LOCAL_STORAGE_URL,
        CONVEX_SITE_URL: env.CONVEX_SITE_URL,
        STORAGE_SIGNING_SECRET: env.STORAGE_SIGNING_SECRET,
        S3_ENDPOINT: env.S3_ENDPOINT,
        S3_REGION: env.S3_REGION,
        S3_BUCKET: env.S3_BUCKET,
        S3_ACCESS_KEY_ID: env.S3_ACCESS_KEY_ID,
        S3_SECRET_ACCESS_KEY: env.S3_SECRET_ACCESS_KEY,
      }),
    );
  } catch (e) {
    throw appError("NOT_CONFIGURED", `object storage is not configured: ${(e as Error).message}`);
  }
}
