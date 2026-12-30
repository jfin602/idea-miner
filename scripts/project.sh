#!/usr/bin/env bash
set -euo pipefail
umask 077

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
usage() { echo "Usage: $0 create <parent-dir> <new-name> | inspect <project-dir> | settings <project-dir> < JSON | migrate <project-dir>" >&2; exit 2; }
(( $# >= 2 )) || usage
command=$1
shift

case "$command" in
  create)
    (( $# == 2 )) || usage
    parent=$(realpath -- "$1")
    name=$2
    [[ -d $parent && -n $name && $name != . && $name != .. && $name != *'/'* && $name != *'\\'* && ! $name =~ [[:cntrl:]] ]] || { echo 'Invalid parent or project name.' >&2; exit 2; }
    project="$parent/$name"
    mkdir -- "$project" # Fails if the project directory already exists.
    mkdir -- "$project/raw" "$project/findings"
    id=$(cat /proc/sys/kernel/random/uuid)
    jq -n --arg id "$id" --arg name "$name" --rawfile prompt "$script_dir/default-prompt.txt" '{app:"idea-miner",version:1,id:$id,name:$name,config:{focus:"",prompt:$prompt,model:"",chunkSize:12000,pointLimit:8}}' > "$project/idea-miner.json"
    node "$script_dir/engine.mjs" init "$project"
    jq -n --arg path "$project" --slurpfile info "$project/idea-miner.json" '{path:$path,info:$info[0]}'
    ;;
  inspect|settings|migrate)
    (( $# == 1 )) || usage
    project=$(realpath -- "$1")
    [[ -d $project/raw && -f $project/idea-miner.json ]] || { echo 'Not an Idea Miner project.' >&2; exit 2; }
    jq -e '.app == "idea-miner" and .version == 1 and (.id | type == "string")' "$project/idea-miner.json" >/dev/null || { echo 'Invalid project manifest.' >&2; exit 2; }
    if [[ $command == migrate ]]; then
      mkdir -p -- "$project/findings"
      exec 8>"$project/findings/.migration.lock"
      flock -n 8 || { echo 'Cannot migrate while a review is being saved.' >&2; exit 1; }
      exec 9>"$project/findings/.extraction.lock"
      flock -n 9 || { echo 'Cannot migrate while extraction is active.' >&2; exit 1; }
      node "$script_dir/engine.mjs" migrate "$project"
      exit
    fi
    if [[ $command == settings ]]; then
      payload=$(cat)
      jq -e '(.focus|type=="string" and length>0) and (.prompt|type=="string" and contains("{{focus}}")) and (.model|type=="string") and (.chunkSize|type=="number" and .>=1000 and .<=30000 and floor==.) and (.pointLimit|type=="number" and .>=1 and .<=20 and floor==.)' <<< "$payload" >/dev/null || { echo 'Invalid extraction settings.' >&2; exit 2; }
      temporary=$(mktemp -- "$project/.idea-miner.XXXXXX")
      trap 'rm -f -- "$temporary"' EXIT
      jq --argjson config "$payload" '.config = $config' "$project/idea-miner.json" > "$temporary"
      mv -- "$temporary" "$project/idea-miner.json"
    fi
    jq -n --arg path "$project" --slurpfile info "$project/idea-miner.json" '{path:$path,info:$info[0]}'
    ;;
  *) usage ;;
esac
