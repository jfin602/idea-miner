#!/usr/bin/env bash
set -euo pipefail
(( $# == 1 )) || { echo "Usage: $0 <project-dir>" >&2; exit 2; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
node "$script_dir/engine.mjs" saved-points "$1"
