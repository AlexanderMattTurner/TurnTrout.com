#!/usr/bin/env bash
# Concatenate every downloaded shard log under logs/ into combined-logs.log.
set -euo pipefail

# download-artifact doesn't create the dir if no matching
# artifacts exist (e.g. when all shards were cancelled before
# uploading). Make sure it's there so the cd doesn't fail.
mkdir -p logs && [[ -d logs ]]
cd logs
{
  echo "Concatenated logs from failed shards:"
  shopt -s nullglob
  had_any=false
  for logfile in */playwright-run.log; do
    had_any=true
    shard_dir=$(dirname "$logfile")
    echo ""
    echo "=================================================="
    echo "Logs from artifact: $shard_dir"
    echo "=================================================="
    cat "$logfile"
  done
  if [ "$had_any" = "false" ]; then
    echo ""
    echo "No shard logs were uploaded — likely all shards were cancelled before producing artifacts."
  fi
} >../combined-logs.log
