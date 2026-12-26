#!/usr/bin/env bash
# Run RETRY_COMMAND until it succeeds or MAX_ATTEMPTS is spent.
# Env: RETRY_COMMAND, MAX_ATTEMPTS, INITIAL_DELAY, MAX_DELAY, TIMEOUT_MINUTES
# No `-e`: the loop reads each attempt's exit code from `$?`.
set -uo pipefail

attempt=1
delay="$INITIAL_DELAY"

timeout_prefix=()
if ! [[ "$TIMEOUT_MINUTES" =~ ^[0-9]+$ ]]; then
  echo "::error::timeout-minutes must be a whole number, got '$TIMEOUT_MINUTES'"
  exit 1
fi
limit_minutes="$TIMEOUT_MINUTES"
if [ "$limit_minutes" -gt 0 ]; then
  timeout_secs=$((limit_minutes * 60))
  if command -v timeout &>/dev/null; then
    timeout_prefix=(timeout --kill-after=30 "$timeout_secs")
  else
    # shellcheck disable=SC2016 # Perl expands @ARGV and shift, not the shell
    timeout_prefix=(perl -e 'alarm shift; exec @ARGV' "$timeout_secs")
  fi
fi

# retry-loop-ok: this is the shared retry helper
while :; do
  echo "::group::Attempt $attempt/$MAX_ATTEMPTS"
  if [ "${#timeout_prefix[@]}" -gt 0 ]; then
    "${timeout_prefix[@]}" bash -c "$RETRY_COMMAND"
  else
    bash -c "$RETRY_COMMAND"
  fi
  rc=$?
  echo "::endgroup::"
  if [ "$rc" -eq 0 ]; then
    if [ "$attempt" -gt 1 ]; then
      echo "::notice::Command succeeded on attempt $attempt"
    fi
    exit 0
  fi
  # 124 is `timeout`'s exit code; 142 is death by the Perl fallback's SIGALRM.
  if [ "${#timeout_prefix[@]}" -gt 0 ] && { [ "$rc" -eq 124 ] || [ "$rc" -eq 142 ]; }; then
    echo "::warning::Attempt $attempt timed out after ${limit_minutes}m"
  fi
  if [ "$attempt" -ge "$MAX_ATTEMPTS" ]; then
    echo "::error::Command failed after $MAX_ATTEMPTS attempts (last exit code $rc)"
    exit "$rc"
  fi
  echo "::warning::Attempt $attempt failed (exit $rc). Retrying in ${delay}s..."
  sleep "$delay"
  attempt=$((attempt + 1))
  delay=$((delay * 2))
  if [ "$delay" -gt "$MAX_DELAY" ]; then
    delay="$MAX_DELAY"
  fi
done
