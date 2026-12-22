#!/usr/bin/env bash
# Creates a compressed logical backup of the production database (pg_dump -Fc),
# validates the archive and uploads it to the project's Neon Object Storage
# (S3-compatible) bucket. Used by .github/workflows/db-backup.yml and safe to
# run locally with the same environment variables.

set -euo pipefail

: "${BACKUP_DATABASE_URL:?BACKUP_DATABASE_URL is required}"
: "${BACKUP_S3_ENDPOINT_URL:?BACKUP_S3_ENDPOINT_URL is required}"
: "${AWS_ACCESS_KEY_ID:?AWS_ACCESS_KEY_ID is required}"
: "${AWS_SECRET_ACCESS_KEY:?AWS_SECRET_ACCESS_KEY is required}"
BACKUP_S3_BUCKET="${BACKUP_S3_BUCKET:-agentboard-backups}"
BACKUP_RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
AWS_DEFAULT_REGION="${AWS_DEFAULT_REGION:-us-east-1}"
export AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY AWS_DEFAULT_REGION

timestamp="$(date -u +%Y%m%dT%H%M%SZ)"
key="agentboard/$(date -u +%Y)/$(date -u +%m)/agentboard-${timestamp}.dump"
workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT
dump_file="$workdir/agentboard-${timestamp}.dump"

pg_major() {
  local tool="$1"
  if command -v "$tool" >/dev/null 2>&1; then
    "$tool" --version | awk '{print $3}' | cut -d. -f1
  else
    echo 0
  fi
}

echo "Dumping database to ${dump_file} ..."
if [ "$(pg_major pg_dump)" -ge 18 ]; then
  pg_dump --format=custom --no-owner --no-privileges \
    --file="$dump_file" --dbname="$BACKUP_DATABASE_URL"
else
  docker run --rm postgres:18-alpine pg_dump --format=custom --no-owner --no-privileges \
    --dbname="$BACKUP_DATABASE_URL" > "$dump_file"
fi

if [ ! -s "$dump_file" ] || [ "$(head -c 5 "$dump_file")" != "PGDMP" ]; then
  echo "pg_dump did not produce a valid custom-format archive" >&2
  exit 1
fi

echo "Validating archive ..."
if [ "$(pg_major pg_restore)" -ge 18 ]; then
  pg_restore --list "$dump_file" > /dev/null
else
  docker run --rm -i postgres:18-alpine pg_restore --list < "$dump_file" > /dev/null
fi

aws_ep=(aws --endpoint-url "$BACKUP_S3_ENDPOINT_URL")
size_bytes="$(wc -c < "$dump_file" | tr -d ' ')"
echo "Uploading ${size_bytes} bytes to s3://${BACKUP_S3_BUCKET}/${key} ..."
"${aws_ep[@]}" s3 cp "$dump_file" "s3://${BACKUP_S3_BUCKET}/${key}" --only-show-errors

remote_size="$("${aws_ep[@]}" s3api head-object --bucket "$BACKUP_S3_BUCKET" \
  --key "$key" --query 'ContentLength' --output text)"
if [ "$remote_size" != "$size_bytes" ]; then
  echo "Uploaded object size mismatch: local=${size_bytes} remote=${remote_size}" >&2
  exit 1
fi
echo "Backup uploaded and verified: s3://${BACKUP_S3_BUCKET}/${key} (${size_bytes} bytes)"

cutoff_epoch="$(( $(date -u +%s) - BACKUP_RETENTION_DAYS * 86400 ))"
echo "Pruning backups older than ${BACKUP_RETENTION_DAYS} days ..."
"${aws_ep[@]}" s3api list-objects-v2 --bucket "$BACKUP_S3_BUCKET" --prefix "agentboard/" \
  --query 'Contents[].[Key,LastModified]' --output text |
while IFS=$'\t' read -r old_key last_modified; do
  [ -n "${old_key:-}" ] || continue
  [ "$old_key" = "None" ] && continue
  last_epoch="$(date -u -d "$last_modified" +%s)"
  if [ "$last_epoch" -lt "$cutoff_epoch" ]; then
    echo "Deleting expired backup ${old_key}"
    "${aws_ep[@]}" s3api delete-object --bucket "$BACKUP_S3_BUCKET" --key "$old_key" > /dev/null
  fi
done

echo "Backup completed at $(date -u +%Y-%m-%dT%H:%M:%SZ)."
