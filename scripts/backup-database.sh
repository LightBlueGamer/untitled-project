#!/usr/bin/env sh
set -eu
umask 077

cd "$(dirname "$0")/.."
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/prestigious}"
DAILY_KEEP_DAYS="${DAILY_KEEP_DAYS:-7}"
WEEKLY_KEEP_DAYS="${WEEKLY_KEEP_DAYS:-56}"
OFFSITE_KEEP_DAYS="${OFFSITE_KEEP_DAYS:-56}"
OFFSITE_REMOTE="${OFFSITE_REMOTE:-r2crypt:}"
RCLONE="${RCLONE:-$(command -v "$HOME/.local/bin/rclone" || command -v rclone || true)}"
COMPOSE="docker compose -f compose.yaml"

ops_event() {
    printf "%s\n" "INSERT INTO ops_events (source,kind,level,title,body) VALUES (:'source',:'kind',:'level',:'title',:'body');" |
        $COMPOSE exec -T postgres sh -c 'psql -q -X -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v kind="$1" -v level="$2" -v title="$3" -v body="$4" -v source="$5"' ops "$1" "$2" "$3" "$4" "${5:-backup}" >/dev/null 2>&1 || true
}

mkdir -p "$BACKUP_DIR/daily" "$BACKUP_DIR/weekly"
stamp="$(date +%Y-%m-%d)"
target="$BACKUP_DIR/daily/prestigious-$stamp.dump"
partial="$target.partial"
reported=""
finish() {
    code=$?
    rm -f "$partial"
    if [ "$code" -ne 0 ] && [ -z "$reported" ]; then
        ops_event backup_failed error "Backup failed" "The backup script exited with status $code. See $BACKUP_DIR/backup.log."
    fi
}
trap finish EXIT

ops_event backup_start info "Backup started" "Dumping the database to $target."
$COMPOSE exec -T postgres sh -c 'pg_dump --format=custom --compress=9 -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$partial"
tables="$($COMPOSE exec -T postgres pg_restore --list < "$partial" | grep -c "TABLE DATA" || true)"
if [ "$tables" -eq 0 ]; then
    echo "$(date -Is) backup failed: dump contains no table data" >&2
    ops_event backup_failed error "Backup failed" "The dump contains no table data."
    reported=1
    exit 1
fi
mv "$partial" "$target"

if [ "$(date +%u)" = 7 ]; then
    ln -f "$target" "$BACKUP_DIR/weekly/prestigious-$stamp.dump"
fi
find "$BACKUP_DIR/daily" -name 'prestigious-*.dump' -mtime +"$DAILY_KEEP_DAYS" -delete
find "$BACKUP_DIR/weekly" -name 'prestigious-*.dump' -mtime +"$WEEKLY_KEEP_DAYS" -delete

size="$(du -h "$target" | cut -f1)"
echo "$(date -Is) backup ok: $target ($size, $tables tables)"
ops_event backup_ok info "Backup finished" "$size, $tables tables."

if [ -n "$OFFSITE_REMOTE" ]; then
    if [ -z "$RCLONE" ] || ! "$RCLONE" listremotes | grep -qx "${OFFSITE_REMOTE%%:*}:"; then
        echo "$(date -Is) off-site upload skipped: rclone remote ${OFFSITE_REMOTE%%:*} is not configured" >&2
        ops_event upload_failed error "Off-site upload skipped" "The rclone remote ${OFFSITE_REMOTE%%:*} is not configured. The local backup is kept."
        reported=1
        exit 1
    fi
    if "$RCLONE" copyto --retries 3 "$target" "${OFFSITE_REMOTE}daily/prestigious-$stamp.dump"; then
        echo "$(date -Is) off-site upload ok: ${OFFSITE_REMOTE}daily/prestigious-$stamp.dump"
        ops_event upload_ok info "Off-site upload finished" "${OFFSITE_REMOTE}daily/prestigious-$stamp.dump"
    else
        echo "$(date -Is) off-site upload failed; the local backup is kept" >&2
        ops_event upload_failed error "Off-site upload failed" "rclone could not upload the backup. The local backup is kept."
        reported=1
        exit 1
    fi
    if "$RCLONE" delete --retries 3 --min-age "${OFFSITE_KEEP_DAYS}d" --include '/prestigious-*.dump' "${OFFSITE_REMOTE}daily"; then
        echo "$(date -Is) off-site cleanup ok: copies older than $OFFSITE_KEEP_DAYS days are removed"
    else
        echo "$(date -Is) off-site cleanup failed; the new backup was uploaded" >&2
        ops_event cleanup_failed error "Off-site cleanup failed" "rclone could not remove copies older than $OFFSITE_KEEP_DAYS days. The new backup was uploaded." backup_cleanup
        reported=1
        exit 1
    fi
fi
