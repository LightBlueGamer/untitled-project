#!/usr/bin/env sh
set -eu
umask 077

cd "$(dirname "$0")/.."
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/prestigious}"
DAILY_KEEP_DAYS="${DAILY_KEEP_DAYS:-7}"
WEEKLY_KEEP_DAYS="${WEEKLY_KEEP_DAYS:-56}"
OFFSITE_REMOTE="${OFFSITE_REMOTE:-r2crypt:}"
RCLONE="${RCLONE:-$(command -v "$HOME/.local/bin/rclone" || command -v rclone || true)}"
COMPOSE="docker compose -f compose.yaml"

mkdir -p "$BACKUP_DIR/daily" "$BACKUP_DIR/weekly"
stamp="$(date +%Y-%m-%d)"
target="$BACKUP_DIR/daily/prestigious-$stamp.dump"
partial="$target.partial"
trap 'rm -f "$partial"' EXIT

$COMPOSE exec -T postgres sh -c 'pg_dump --format=custom --compress=9 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$partial"
tables="$($COMPOSE exec -T postgres pg_restore --list < "$partial" | grep -c "TABLE DATA" || true)"
if [ "$tables" -eq 0 ]; then
    echo "$(date -Is) backup failed: dump contains no table data" >&2
    exit 1
fi
mv "$partial" "$target"

if [ "$(date +%u)" = 7 ]; then
    ln -f "$target" "$BACKUP_DIR/weekly/prestigious-$stamp.dump"
fi
find "$BACKUP_DIR/daily" -name 'prestigious-*.dump' -mtime +"$DAILY_KEEP_DAYS" -delete
find "$BACKUP_DIR/weekly" -name 'prestigious-*.dump' -mtime +"$WEEKLY_KEEP_DAYS" -delete

echo "$(date -Is) backup ok: $target ($(du -h "$target" | cut -f1), $tables tables)"

if [ -n "$OFFSITE_REMOTE" ] && [ -n "$RCLONE" ] && "$RCLONE" listremotes | grep -qx "${OFFSITE_REMOTE%%:*}:"; then
    if "$RCLONE" copyto --retries 3 "$target" "${OFFSITE_REMOTE}daily/prestigious-$stamp.dump"; then
        echo "$(date -Is) off-site upload ok: ${OFFSITE_REMOTE}daily/prestigious-$stamp.dump"
    else
        echo "$(date -Is) off-site upload failed; the local backup is kept" >&2
        exit 1
    fi
fi
