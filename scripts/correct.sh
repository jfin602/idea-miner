#!/usr/bin/env bash
set -euo pipefail
(( $# == 1 )) || { echo "Usage: $0 <project-dir> < correction.json" >&2; exit 2; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project=$(realpath -- "$1")
exec 8>"$project/findings/.migration.lock"
flock -x 8
exec 9>"$project/findings/.extraction.lock"
flock -n 9 || { echo 'Stop extraction before correcting a saved failure.' >&2; exit 1; }
node "$script_dir/engine.mjs" correct "$project"
