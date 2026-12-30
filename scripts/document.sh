#!/usr/bin/env bash
set -euo pipefail
(( $# == 1 )) || { echo "Usage: $0 <project-dir>" >&2; exit 2; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project=$(realpath -- "$1")
exec 8>"$project/findings/.migration.lock"
flock -s -n 8 || { echo 'Cannot build a document while this project is changing.' >&2; exit 1; }
node "$script_dir/engine.mjs" document "$project"
