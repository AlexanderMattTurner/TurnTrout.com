#!/usr/bin/env bash
# Decide whether an approval covers every diff in the main run, and write
# `covered` and `reason` to GITHUB_OUTPUT.
# Env: SHARDS_OK, STAGING_DIR
set -euo pipefail

covered="true"
reason=""
shopt -s nullglob
status_files=(./main-shard-statuses/*.txt)
if [ "$SHARDS_OK" != "true" ]; then
  covered="false"
  reason="one or more of the main run's shard jobs did not finish cleanly, so its failure cannot be classified as snapshot-only"
elif [ "${#status_files[@]}" -eq 0 ]; then
  covered="false"
  reason="the main run uploaded no shard statuses, so its failure cannot be classified"
elif grep -qx "has_real_failures=true" "${status_files[@]}"; then
  covered="false"
  reason="the main run has real (non-snapshot) failures"
else
  # Capture via command substitution so a script crash aborts the
  # step under `set -e` (process substitution would swallow it).
  names_output=$(uv run python scripts/approve_baselines_from_artifacts.py ./main-blob-reports --names-only)
  if [ -z "$names_output" ]; then
    covered="false"
    reason="the main run produced no snapshot attachments to compare against"
  else
    mapfile -t main_names <<<"$names_output"
    for name in "${main_names[@]}"; do
      if [ ! -f "$STAGING_DIR/$name" ]; then
        covered="false"
        reason="the main run has diffs beyond this approval (e.g. $name)"
        break
      fi
    done
  fi
fi
echo "covered=$covered"
if [ -n "$reason" ]; then
  echo "reason: $reason"
fi
{
  echo "covered=$covered"
  echo "reason=$reason"
} >>"$GITHUB_OUTPUT"
