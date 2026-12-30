#!/usr/bin/env bash
set -euo pipefail
(( $# == 1 )) || { echo "Usage: $0 <project-dir>" >&2; exit 2; }
project=$(realpath -- "$1")
"$(dirname -- "$0")/project.sh" inspect "$project" >/dev/null
while IFS= read -r -d '' file; do
  relative=${file#"$project"/}
  jq -nc --arg path "$relative" --argjson lines "$(awk 'END { print NR }' "$file")" '{path:$path,lines:$lines}'
done < <(find "$project/raw" -type f -iname '*.md' -print0 | sort -z) | jq -s '.'
