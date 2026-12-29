#!/bin/sh
# The nightly backup: `infra/compose/backup-offsite.sh`. It takes a backup (backup.sh), copies it to the bucket (offsite.sh), checks that the copy is there and is the size of the file, and only
# then deletes the copies older than QB_BACKUP_KEEP_DAYS days (default 14), by the date in their names. The copy on this host's disk is removed at the end: it protects against nothing this host
# does to itself, and a disk that fills up with them is a worse failure than the one they guard against.
#
# It exits non-zero, saying why, if any step fails, and prunes nothing unless the new copy is there: a night that fails keeps every copy that is. It only ever deletes a name that is exactly
# `questionbank-<UTC time>.tar` in its own folder, so a file put there by hand is never touched. The settings are offsite.sh's, and QB_ENV_FILE the stack's (backup.sh).
set -eu
here=$(cd "$(dirname "$0")" && pwd)
keep=${QB_BACKUP_KEEP_DAYS:-14}
case "$keep" in '' | *[!0-9]*) echo "backup-offsite.sh: QB_BACKUP_KEEP_DAYS must be a whole number of days" >&2; exit 2 ;; esac
work=$(mktemp -d "${TMPDIR:-/tmp}/qb-offsite.XXXXXX")
trap 'rm -rf "$work"' EXIT
name="questionbank-$(date -u +%Y%m%dT%H%M%SZ).tar"
sh "$here/backup.sh" "$work/$name"
sh "$here/offsite.sh" put "$work/$name" "$name"
want=$(wc -c < "$work/$name" | tr -d ' ')
got=$(sh "$here/offsite.sh" size "$name") || { echo "backup-offsite.sh: $name is not in the bucket after it was copied" >&2; exit 1; }
[ "$got" = "$want" ] || { echo "backup-offsite.sh: $name is $got bytes in the bucket and $want here; nothing was pruned" >&2; exit 1; }
cutoff=$(date -u -d "$keep days ago" +%Y%m%dT%H%M%SZ 2> /dev/null || date -u -v-"$keep"d +%Y%m%dT%H%M%SZ)
pruned=0
for entry in $(sh "$here/offsite.sh" list); do
  old=${entry#*;}
  case "$old" in questionbank-????????T??????Z.tar) ;; *) continue ;; esac
  stamp=${old#questionbank-}
  stamp=${stamp%.tar}
  if awk -v a="$stamp" -v b="$cutoff" 'BEGIN { exit !(a < b) }'; then
    sh "$here/offsite.sh" delete "$old"
    pruned=$((pruned + 1))
  fi
done
echo "backup-offsite.sh: $name ($want bytes) is in the bucket; $pruned older than $keep days deleted"
# Optional: one GET to QB_BACKUP_PING_URL (a free checker such as healthchecks.io, which emails the owner when a night is missed). It is sent only here, after the copy is checked, so a night
# that failed sends nothing; and it is the last thing done, so a ping that fails or hangs cannot undo or fail a backup that is already in the bucket.
if [ -n "${QB_BACKUP_PING_URL:-}" ]; then
  ${QB_CURL:-curl} -fsS -m 20 --retry 2 -o /dev/null "$QB_BACKUP_PING_URL" || echo "backup-offsite.sh: the ping to QB_BACKUP_PING_URL failed; the backup is in the bucket" >&2
fi
