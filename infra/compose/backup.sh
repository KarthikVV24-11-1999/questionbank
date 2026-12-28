#!/bin/sh
# Takes a backup of everything the Compose stack keeps (M8-50, Track V): `infra/compose/backup.sh <file>`, a tar file holding two things:
#
#   questionbank.dump   a custom-format `pg_dump` of the `questionbank` database, run inside the postgres container, so it needs no client on the host and no password (the container's own socket
#                       is trusted; the published port is not, D123). `pg_dump` reads one consistent snapshot while the API is running, so nothing has to be stopped.
#   media.tar           the files the API keeps on the named volume `qb-media` (the media and the analytics beside them), read through the API's own image, which has the volume mounted. The mail directory is
#                       not in it: a message holds a link that signs a person in, and nothing in it is worth keeping.
#
# The file is written under a temporary name and moved into place only when the dump is not empty, `pg_restore --list` can read it and the tar can be listed, so a backup that is there is a backup
# that can be read; a backup that can be read is not yet one that restores, which is what `restore.sh` and the drill (`restore-drill.mjs`) are for.
#
# Not here: where the file goes. It is on the host's disk when this ends, which is the host this protects against nothing; `backup-offsite.sh` copies it to a bucket (docs/DEPLOYMENT.md).
# QB_ENV_FILE names the file the stack's settings are in, if they are not in the environment; QB_DOCKER names the docker binary, for a test that stands in for it.
set -eu
[ "$#" -eq 1 ] || { echo "usage: backup.sh <file>" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
docker=${QB_DOCKER:-docker}
compose() { if [ -n "${QB_ENV_FILE:-}" ]; then $docker compose --env-file "$QB_ENV_FILE" -f "$here/docker-compose.yml" "$@"; else $docker compose -f "$here/docker-compose.yml" "$@"; fi; }
case "$1" in /*) target=$1 ;; *) target=$PWD/$1 ;; esac
work=$(mktemp -d "${TMPDIR:-/tmp}/qb-backup.XXXXXX")
trap 'rm -rf "$work" "$target.partial"' EXIT
compose exec -T postgres pg_dump -U postgres --format=custom --no-owner questionbank > "$work/questionbank.dump"
[ -s "$work/questionbank.dump" ] || { echo "backup.sh: the dump is empty" >&2; exit 1; }
compose exec -T postgres pg_restore --list < "$work/questionbank.dump" > /dev/null || { echo "backup.sh: the dump cannot be read back" >&2; exit 1; }
compose run --rm --no-deps -T --entrypoint sh api -c 'cd /var/media && mkdir -p files analytics && tar -cf - files analytics' > "$work/media.tar"
tar -tf "$work/media.tar" > /dev/null || { echo "backup.sh: the media files cannot be read back" >&2; exit 1; }
(cd "$work" && tar -cf "$target.partial" questionbank.dump media.tar)
mv "$target.partial" "$target"
echo "backup.sh: $(wc -c < "$target" | tr -d ' ') bytes in $1"
