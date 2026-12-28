#!/bin/sh
# Restores from the bucket (Track V): `infra/compose/restore-offsite.sh <name | latest>`. It fetches the named copy (names are what `offsite.sh list` shows), and restores the stack from it with restore.sh,
# which REPLACES the database and the media files. `latest` is the newest `questionbank-<UTC time>.tar` in the folder. Nothing on this host's disk is needed: the host may be a new one.
set -eu
[ "$#" -eq 1 ] || { echo "usage: restore-offsite.sh <name | latest>" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
name=$1
if [ "$name" = latest ]; then
  name=$(sh "$here/offsite.sh" list | awk -F';' '$2 ~ /^questionbank-[0-9]{8}T[0-9]{6}Z\.tar$/ { print $2 }' | sort | tail -n 1)
  [ -n "$name" ] || { echo "restore-offsite.sh: there is no backup in the bucket" >&2; exit 1; }
fi
work=$(mktemp -d "${TMPDIR:-/tmp}/qb-fetch.XXXXXX")
trap 'rm -rf "$work"' EXIT
sh "$here/offsite.sh" get "$name" "$work/$name"
[ -s "$work/$name" ] || { echo "restore-offsite.sh: $name came back empty" >&2; exit 1; }
echo "restore-offsite.sh: fetched $name ($(wc -c < "$work/$name" | tr -d ' ') bytes)"
sh "$here/restore.sh" "$work/$name"
