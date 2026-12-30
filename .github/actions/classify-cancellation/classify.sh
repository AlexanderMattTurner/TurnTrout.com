#!/usr/bin/env bash
# Tell a superseded run (exit 0) from a directly cancelled one (exit 1).
# Env: GH_TOKEN, REPO, WORKFLOW_NAME, HEAD_BRANCH, EVENT_NAME, MY_RUN_NUMBER
set -euo pipefail

# A supersession implies a newer run of this same workflow started for
# the same branch+event and cancelled us; run_number is monotonic, so a
# higher one for the same (name, head_branch) means we were superseded.
newer=""
# retry-loop-ok: `gh api` has no retry flag, and no shell retry helper exists here
for attempt in 1 2 3; do
  if newer=$(gh api \
    "/repos/${REPO}/actions/runs?event=${EVENT_NAME}&per_page=100" \
    --jq '[.workflow_runs[]
           | select(.name == env.WORKFLOW_NAME
                    and .head_branch == env.HEAD_BRANCH
                    and .run_number > (env.MY_RUN_NUMBER | tonumber))]
          | length'); then
    break
  fi
  echo "gh api attempt ${attempt} failed; retrying..." >&2
  sleep "$((attempt * 2))"
done
if [ -z "$newer" ]; then
  echo "Could not determine whether a newer run exists; failing closed." >&2
  exit 1
fi
if [ "$newer" -gt 0 ]; then
  echo "Superseded: ${newer} newer run(s) for ${HEAD_BRANCH} (${EVENT_NAME}). Cancellation is expected."
  echo "superseded=true" >>"$GITHUB_OUTPUT"
else
  echo "No newer run for ${HEAD_BRANCH} (${EVENT_NAME}); this run was cancelled directly. Failing the required check."
  echo "superseded=false" >>"$GITHUB_OUTPUT"
  exit 1
fi
