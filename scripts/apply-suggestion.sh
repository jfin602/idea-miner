#!/usr/bin/env bash
set -euo pipefail
(( $# == 1 )) || { echo "Usage: $0 <project-dir> < suggestion.json" >&2; exit 2; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project=$(realpath -- "$1")
exec 8>"$project/findings/.migration.lock"
flock -x 8
node "$script_dir/engine.mjs" apply-suggestion "$project"
