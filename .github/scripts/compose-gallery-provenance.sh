#!/usr/bin/env bash
# Compose the gallery's provenance note and write it to GITHUB_OUTPUT.
# Env: EVENT_NAME, REF_NAME, ENVIRONMENTS, and the R2 credentials
set -euo pipefail

args=(--event-name "$EVENT_NAME" --ref-name "$REF_NAME"
  --environments "$ENVIRONMENTS")
if [ "$EVENT_NAME" = "schedule" ]; then
  sha="$(uv run python scripts/visual_drift.py read-provenance)"
  if [ -n "$sha" ]; then
    args+=(--provenance-sha "$sha")
    if git cat-file -e "${sha}^{commit}" 2>/dev/null; then
      # Capture via command substitution (not process substitution)
      # so a render-paths crash aborts the step under `set -e` rather
      # than leaving `paths` empty — an empty pathspec would diff ALL
      # paths and mislabel unrelated changes as rendering-relevant.
      paths_output="$(uv run python scripts/visual_drift.py render-paths)"
      mapfile -t paths <<<"$paths_output"
      git diff --name-only "$sha" HEAD -- "${paths[@]}" >changed-paths.txt
      args+=(--changed-paths-file changed-paths.txt)
    else
      args+=(--changed-unknown)
    fi
  fi
fi
note="$(uv run python scripts/visual_drift.py compose-note "${args[@]}")"
echo "note=${note}" >>"$GITHUB_OUTPUT"
