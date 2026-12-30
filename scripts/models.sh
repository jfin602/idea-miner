#!/usr/bin/env bash
set -euo pipefail
base=${LM_STUDIO_URL:-http://127.0.0.1:1234/v1}
curl --fail --silent --show-error --max-time 10 "${base%/}/models" | jq -e '{models:[.data[]? | .id | select(type == "string")]}'
