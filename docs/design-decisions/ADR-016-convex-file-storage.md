# ADR-016: File storage in Convex

**Status:** accepted (2026-12-29)

## Context

The deployment moved its backend to Convex cloud. Running SeaweedFS (or paying for an S3
service) on the VPS only to hold model files adds a service to host, secure and back up.

## Decision

Add a third backend, `STORAGE_BACKEND=convex`, without changing the storage contract (ADR-001):

- Same HMAC-signed, short-lived, single-key, single-method links as the `local` dev backend,
  issued by `@formgrid/shared`'s signer with `STORAGE_SIGNING_SECRET`.
- Served by the deployment's HTTP routes `/storage/<key>` (`convex/storageHttp.ts`); the file
  goes into Convex file storage, and `storedObjects` maps the project-scoped key to its file.
- Re-uploading a key replaces the file (the old one is deleted); DELETE removes both.
- Routes answer 404 unless the deployment uses the `convex` backend.
- Workers derive the site URL from `CONVEX_URL` (`.convex.cloud` → `.convex.site`).

## Consequences

- Nothing to host for storage; backups come with Convex.
- Uploads are capped at 40 MB: an HTTP action buffers the body in 64 MiB of memory.
  Responses are limited to 100 MiB. Larger files need the `s3` backend.
- Signed links remain bearer links (CORS `*`, no cookies), expiring after `SIGNED_URL_TTL_SECONDS`.
