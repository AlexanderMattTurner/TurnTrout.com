#!/usr/bin/env bash
# Block until the visual-testing and playwright-tests checks pass on a commit.
# Env: GH_TOKEN, GITHUB_REPOSITORY, GITHUB_SHA
set -euo pipefail

# Poll check-run conclusions on the commit instead of watching
# specific workflow runs. A cancelled or replaced run leaves
# several check runs per name; sort_by(.started_at)|last picks the
# most recent one for each name.
# Per-check wall-clock deadline. The 90-min job timeout is the outer
# bound; this inner deadline fails a single check fast (with a clear
# message) if it never even produces a check-run, instead of burning
# the whole job budget polling a check that will never appear.
CHECK_DEADLINE_SECONDS=2700 # ~45 min per check
for CHECK_NAME in visual-testing playwright-tests; do
  echo "Waiting for $CHECK_NAME..."
  CANCEL_RETRIES=0
  MAX_CANCEL_RETRIES=10 # Wait up to ~5 min for a replacement run
  POLL_INTERVAL=30
  MAX_POLL_INTERVAL=120
  CHECK_START=$(date +%s)
  # retry-loop-ok: this polls for a check to finish, it does not retry a failure
  while true; do
    if [ $(($(date +%s) - CHECK_START)) -ge "$CHECK_DEADLINE_SECONDS" ]; then
      echo "::error::$CHECK_NAME did not conclude within $((CHECK_DEADLINE_SECONDS / 60)) min (no successful check-run observed). Failing fast."
      exit 1
    fi
    if ! RESULT=$(gh api "repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/check-runs" \
      --jq "[.check_runs[] | select(.name == \"$CHECK_NAME\")] | sort_by(.started_at) | last | .conclusion // empty"); then
      echo "::warning::Could not read $CHECK_NAME; polling again until the deadline."
      RESULT=""
    fi

    case "$RESULT" in
    success)
      echo "$CHECK_NAME passed"
      break
      ;;
    "")
      CANCEL_RETRIES=0
      echo "$CHECK_NAME still pending, waiting ${POLL_INTERVAL}s..."
      sleep "$POLL_INTERVAL"
      # Exponential backoff with cap
      POLL_INTERVAL=$((POLL_INTERVAL + POLL_INTERVAL / 4))
      [ "$POLL_INTERVAL" -gt "$MAX_POLL_INTERVAL" ] && POLL_INTERVAL=$MAX_POLL_INTERVAL
      ;;
    cancelled)
      CANCEL_RETRIES=$((CANCEL_RETRIES + 1))
      if [ "$CANCEL_RETRIES" -ge "$MAX_CANCEL_RETRIES" ]; then
        echo "::error::$CHECK_NAME was cancelled with no replacement after $MAX_CANCEL_RETRIES retries"
        exit 1
      fi
      echo "$CHECK_NAME was cancelled, waiting for replacement run ($CANCEL_RETRIES/$MAX_CANCEL_RETRIES)..."
      sleep 30
      ;;
    *)
      echo "::error::$CHECK_NAME concluded with: $RESULT"
      exit 1
      ;;
    esac
  done
done
