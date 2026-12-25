# Backups and restore

## What is backed up

| Data                                         | How                                                                                   | Verified                                                                                         |
| -------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Convex tables + Convex file storage          | `npx convex export --include-file-storage` (point-in-time snapshot)                   | 2026-12-25 on Linux: restored into a fresh deployment, all 42 tables (1,184 documents) identical |
| Design files (object storage)                | `STORAGE_BACKEND=local`: tar of the storage folder; `s3`: `aws s3 sync` of the bucket | local: 103 files restored, tree SHA-256 identical; S3 path not yet run                           |
| Docker volumes `convex-data`, `seaweed-data` | DokPloy Volume Backups to an S3 destination (named volumes, per DokPloy docs)         | not yet (needs the VPS)                                                                          |

`infrastructure/scripts/backup.sh` writes `BACKUP_DIR/<UTC stamp>/` with `convex.zip`, the
objects and `MANIFEST.sha256`, and deletes stamps older than `BACKUP_KEEP_DAYS` (14). Run it
nightly and copy the folder off the VPS (another region or provider).

```
CONVEX_SELF_HOSTED_URL=… CONVEX_SELF_HOSTED_ADMIN_KEY=… STORAGE_BACKEND=s3 S3_ENDPOINT=… \
S3_BUCKET=… S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… infrastructure/scripts/backup.sh
```

## Restore (the drill that was run)

1. `cd <backup>; sha256sum -c MANIFEST.sha256`
2. Point the CLI at the target (empty or replaced) deployment and push the functions
   (`npx convex deploy`), then `npx convex import --replace -y convex.zip`.
3. Objects: `tar -C <storage dir> -xf objects.tar` (local) or `aws s3 sync objects/ s3://$S3_BUCKET`.
4. Re-set the deployment settings (`npx convex env set …`); they are not part of the export.
5. Run `pnpm smoke:deploy` against it.

## Upgrading Convex

Per the self-hosting guide (`self-hosted/advanced/upgrading.md`): export before every upgrade;
for an export/import upgrade stop traffic, `npx convex export`, `npx convex env list
--include-values > .env.convex` (secret, delete afterwards), change `CONVEX_BACKEND_IMAGE`,
`npx convex import --replace-all`, `npx convex env set --force --from-file .env.convex`.
