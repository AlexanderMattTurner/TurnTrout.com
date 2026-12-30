#!/usr/bin/env bash
# Decide whether a workflow's expensive jobs run, and write `run` to GITHUB_OUTPUT.
# Env: EVENT_NAME, PATHS_MATCHED, PR_LABELS (JSON array), FORCE_LABELS (comma-separated)
set -euo pipefail

# Pushes and manual dispatches always get full coverage.
if [[ "$EVENT_NAME" != "pull_request" ]]; then
  echo "run=true" >>"$GITHUB_OUTPUT"
  exit 0
fi

# Relevant files changed → run.
if [[ "$PATHS_MATCHED" == "true" ]]; then
  echo "run=true" >>"$GITHUB_OUTPUT"
  exit 0
fi

# A force-run label overrides path filtering.
IFS=',' read -ra forced <<<"$FORCE_LABELS"
for label in "${forced[@]}"; do
  label="$(echo "$label" | xargs)"
  [[ -z "$label" ]] && continue
  if echo "$PR_LABELS" | jq -e --arg l "$label" 'index($l) != null' >/dev/null; then
    echo "run=true" >>"$GITHUB_OUTPUT"
    exit 0
  fi
done

echo "run=false" >>"$GITHUB_OUTPUT"
