#!/bin/sh
# Restores the Compose stack from a backup (M8-50, Track V): `infra/compose/restore.sh <file>`, a file `backup.sh` made.
#
# It stops the services that write (the API, and the two that proxy to it), drops the `questionbank` database, makes it again, and loads the backup into it, and it replaces the media files on the
# volume `qb-media` with the ones in the backup. THE DATABASE AND THE FILES ARE REPLACED: whatever they held since the backup is gone. It does not start the services again, because what to do
# next is the person's call (look at what was restored first); it says how. Restoring into a database that does not exist, or into an empty volume, works the same way.
# QB_ENV_FILE names the file the stack's settings are in, if they are not in the environment; QB_DOCKER names the docker binary.
set -eu
[ "$#" -eq 1 ] && [ -s "$1" ] || { echo "usage: restore.sh <backup file>" >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
docker=${QB_DOCKER:-docker}
compose() { if [ -n "${QB_ENV_FILE:-}" ]; then $docker compose --env-file "$QB_ENV_FILE" -f "$here/docker-compose.yml" "$@"; else $docker compose -f "$here/docker-compose.yml" "$@"; fi; }
work=$(mktemp -d "${TMPDIR:-/tmp}/qb-restore.XXXXXX")
trap 'rm -rf "$work"' EXIT
tar -xf "$1" -C "$work"
[ -s "$work/questionbank.dump" ] && [ -f "$work/media.tar" ] || { echo "restore.sh: $1 is not a backup this stack made (it has no questionbank.dump and media.tar)" >&2; exit 2; }
compose stop api learn studio
compose exec -T postgres dropdb -U postgres --if-exists --force questionbank
compose exec -T postgres createdb -U postgres questionbank
compose exec -T postgres pg_restore -U postgres --dbname=questionbank --exit-on-error --no-owner < "$work/questionbank.dump"
compose run --rm --no-deps -T --entrypoint sh api -c 'cd /var/media && rm -rf files analytics && tar -xf -' < "$work/media.tar"
echo "restore.sh: restored from $1. Start the services: docker compose -f \"$here/docker-compose.yml\" up -d --wait"
