#!/bin/sh
# The bucket the backups are kept in, behind five commands (Track V): `offsite.sh put <file> <name>`, `get <name> <file>`, `list` (one `size;name` a line), `size <name>`, `delete <name>`.
#
# Any S3-compatible bucket: Oracle Cloud Object Storage, Cloudflare R2, or the stand-in the restore drill starts. It is run through `rclone`, in its own container (a pinned image, so nothing is
# installed on the host and nothing but Docker is needed), which is given the settings below as environment variables and never on a command line, where they would be in a process list.
#
#   QB_BACKUP_ENDPOINT           the bucket's S3 address, https://... (required)
#   QB_BACKUP_BUCKET             its name (required; the bucket is not created here)
#   QB_BACKUP_ACCESS_KEY_ID      a key that may read, write and delete in that bucket and in nothing else (required)
#   QB_BACKUP_SECRET_ACCESS_KEY  (required)
#   QB_BACKUP_REGION             the region, if the provider wants one ("auto" for R2); blank otherwise
#   QB_BACKUP_PREFIX             the folder in the bucket (default questionbank-backups)
#   QB_DOCKER, QB_RCLONE_IMAGE   the docker binary, and the rclone image
#
# The container shares the host's network, so an endpoint on this host (the drill's stand-in) is reached at 127.0.0.1.
set -eu
for setting in QB_BACKUP_ENDPOINT QB_BACKUP_BUCKET QB_BACKUP_ACCESS_KEY_ID QB_BACKUP_SECRET_ACCESS_KEY; do
  eval "value=\${$setting:-}"
  [ -n "$value" ] || { echo "offsite.sh: $setting is not set" >&2; exit 2; }
done
docker=${QB_DOCKER:-docker}
image=${QB_RCLONE_IMAGE:-rclone/rclone:1.68.2}
prefix=${QB_BACKUP_PREFIX:-questionbank-backups}
export RCLONE_CONFIG_QB_TYPE=s3 RCLONE_CONFIG_QB_PROVIDER=Other RCLONE_CONFIG_QB_NO_CHECK_BUCKET=true
export RCLONE_CONFIG_QB_ENDPOINT="$QB_BACKUP_ENDPOINT" RCLONE_CONFIG_QB_ACCESS_KEY_ID="$QB_BACKUP_ACCESS_KEY_ID" RCLONE_CONFIG_QB_SECRET_ACCESS_KEY="$QB_BACKUP_SECRET_ACCESS_KEY" RCLONE_CONFIG_QB_REGION="${QB_BACKUP_REGION:-}"
remote="qb:$QB_BACKUP_BUCKET/$prefix"
# rc <host directory to show the container as /data> <rclone arguments>
rc() {
  dir=$1
  shift
  $docker run --rm --network host --user "$(id -u):$(id -g)" -e RCLONE_CONFIG_QB_TYPE -e RCLONE_CONFIG_QB_PROVIDER -e RCLONE_CONFIG_QB_NO_CHECK_BUCKET -e RCLONE_CONFIG_QB_ENDPOINT -e RCLONE_CONFIG_QB_ACCESS_KEY_ID -e RCLONE_CONFIG_QB_SECRET_ACCESS_KEY -e RCLONE_CONFIG_QB_REGION -v "$dir:/data" "$image" "$@"
}
command=${1:-}
case "$command" in
  put) [ "$#" -eq 3 ] && [ -f "$2" ] || { echo "usage: offsite.sh put <file> <name>" >&2; exit 2; }; rc "$(cd "$(dirname "$2")" && pwd)" copyto "/data/$(basename "$2")" "$remote/$3" ;;
  get) [ "$#" -eq 3 ] || { echo "usage: offsite.sh get <name> <file>" >&2; exit 2; }; rc "$(cd "$(dirname "$3")" && pwd)" copyto "$remote/$2" "/data/$(basename "$3")" ;;
  list) rc /tmp lsf --files-only --format "sp" --separator ";" "$remote" ;;
  size) [ "$#" -eq 2 ] || { echo "usage: offsite.sh size <name>" >&2; exit 2; }; sh "$0" list | awk -F';' -v name="$2" '$2 == name { print $1; found = 1 } END { exit found ? 0 : 1 }' ;;
  delete) [ "$#" -eq 2 ] || { echo "usage: offsite.sh delete <name>" >&2; exit 2; }; rc /tmp deletefile "$remote/$2" ;;
  *) echo "usage: offsite.sh put <file> <name> | get <name> <file> | list | size <name> | delete <name>" >&2; exit 2 ;;
esac
