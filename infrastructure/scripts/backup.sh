#!/usr/bin/env bash
# FORMGRID backup (6.4.2): a consistent Convex snapshot (tables + Convex file storage) and the
# design files in object storage, with a SHA-256 manifest. Run nightly (cron or a DokPloy
# schedule) and copy the folder off the VPS; restore steps are in docs/deployment/backup.md.
#   Convex target: CONVEX_SELF_HOSTED_URL + CONVEX_SELF_HOSTED_ADMIN_KEY (production), or the
#   deployment in .env.local (development).
#   Objects: STORAGE_BACKEND=local → LOCAL_STORAGE_DIR is archived; s3 → `aws s3 sync` of
#   S3_BUCKET from S3_ENDPOINT (needs the AWS CLI and S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY).
set -euo pipefail
BACKUP_DIR=${BACKUP_DIR:-./backups}
KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
OUT="$BACKUP_DIR/$STAMP"
mkdir -p "$OUT"
umask 077

echo "convex export → $OUT/convex.zip"
npx convex export --include-file-storage --path "$OUT/convex.zip"

case "${STORAGE_BACKEND:-local}" in
  local)
    : "${LOCAL_STORAGE_DIR:?set LOCAL_STORAGE_DIR}"
    echo "objects (local) → $OUT/objects.tar"
    tar -C "$LOCAL_STORAGE_DIR" -cf "$OUT/objects.tar" .
    ;;
  s3)
    : "${S3_BUCKET:?set S3_BUCKET}" "${S3_ENDPOINT:?set S3_ENDPOINT}"
    echo "objects (s3://$S3_BUCKET) → $OUT/objects/"
    AWS_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY" \
      aws s3 sync "s3://$S3_BUCKET" "$OUT/objects" --endpoint-url "$S3_ENDPOINT" --only-show-errors
    ;;
  *) echo "unknown STORAGE_BACKEND ${STORAGE_BACKEND}" >&2; exit 1 ;;
esac

(cd "$OUT" && find . -type f ! -name MANIFEST.sha256 -print0 | sort -z | xargs -0 sha256sum > MANIFEST.sha256)
echo "manifest: $(wc -l < "$OUT/MANIFEST.sha256") file(s), $(du -sh "$OUT" | cut -f1)"

# Retention: delete backups older than KEEP_DAYS (only folders named like a stamp).
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*T*Z' -mtime +"$KEEP_DAYS" -print -exec rm -rf {} +
echo "backup complete: $OUT"
