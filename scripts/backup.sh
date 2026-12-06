#!/usr/bin/env bash
# Daily database backup. Usage: DATABASE_URL=... BACKUP_DIR=/var/backups/mahisys RETAIN_DAYS=30 scripts/backup.sh
set -euo pipefail
: "${DATABASE_URL:?DATABASE_URL is required}"
BACKUP_DIR="${BACKUP_DIR:-./backups}"
RETAIN_DAYS="${RETAIN_DAYS:-30}"
mkdir -p "$BACKUP_DIR"
file="$BACKUP_DIR/mahisys-$(date +%Y%m%d-%H%M%S).dump"
pg_dump --format=custom --no-owner "$DATABASE_URL" > "$file"
echo "backup written: $file ($(du -h "$file" | cut -f1))"
find "$BACKUP_DIR" -name 'mahisys-*.dump' -mtime +"$RETAIN_DAYS" -delete
