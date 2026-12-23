# @formgrid/api

Development object store for `STORAGE_BACKEND=local`: serves only HMAC-signed, expiring URLs
(one key, one method), enforces content type and size on upload. Production uses an S3 store
(SeaweedFS) instead. The application API itself is Convex (`/convex`).

Run: `STORAGE_SIGNING_SECRET=… pnpm --filter @formgrid/api dev` (port 3300).
