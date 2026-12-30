#!/usr/bin/env bash
set -euo pipefail
(( $# == 2 )) || { echo "Usage: $0 list|create|update|reorder|delete <project-dir> < update.json" >&2; exit 2; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project=$(realpath -- "$2")
exec 8>"$project/findings/.migration.lock"
if [[ $1 == list ]]; then flock -s 8; else flock -x 8; fi
node "$script_dir/engine.mjs" modules "$project" "$1"
