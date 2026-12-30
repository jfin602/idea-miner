#!/usr/bin/env bash
set -euo pipefail
(( $# == 1 )) || { echo "Usage: $0 <project-dir>" >&2; exit 2; }
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project=$(realpath -- "$1")
"$script_dir/project.sh" inspect "$project" >/dev/null
mkdir -p -- "$project/findings"
exec 9>"$project/findings/.extraction.lock"
flock -n 9 || { echo 'Extraction is already active for this project.' >&2; exit 1; }
first_source=$(find "$project/raw" -type f -iname '*.md' ! -empty -print -quit)
[[ -n $first_source ]] || { echo 'Add a nonempty .md file to raw/ before starting extraction.' >&2; exit 1; }
model=$(jq -r '.info.config.model' <("$script_dir/project.sh" inspect "$project"))
[[ -n $model ]] || { echo 'Select a model in project settings first.' >&2; exit 2; }
"$script_dir/models.sh" | jq -e --arg model "$model" 'any(.models[]; . == $model)' >/dev/null || { echo "Model is not in the LM Studio model list: $model" >&2; exit 2; }
found=0
progress_event() {
  if [[ ${IDEA_MINER_EVENTS:-} == 1 ]]; then
    printf '\036%s\n' "$(jq -nc --arg kind "$1" --arg path "$2" '{kind:$kind,path:$path}')" >&2
  fi
}
while IFS= read -r -d '' file; do
  found=1
  relative=${file#"$project"/}
  progress_event file-start "$relative"
  echo "=== $relative ==="
  if ! node "$script_dir/engine.mjs" extract-file "$project" "$relative"; then
    echo "Extraction paused at $relative. Earlier excerpts are saved; rerun to resume." >&2
    exit 1
  fi
  progress_event file-complete "$relative"
done < <(find "$project/raw" -type f -iname '*.md' -print0 | sort -z)
(( found )) || { echo 'No .md files found in raw/.' >&2; exit 1; }
echo 'Extraction complete.'
