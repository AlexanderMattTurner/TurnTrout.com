#!/usr/bin/env bash
# Write the newsletter's start_commit and end_commit to GITHUB_OUTPUT.
# Env: INPUT_COMMIT (optional start override)
set -euo pipefail

end_commit=$(git rev-parse HEAD)

# The default start is what the branch held a month ago. Rounding down to
# midnight makes consecutive drafts overlap by hours when a scheduled run is late.
start_commit="${INPUT_COMMIT:-}"
if [ -z "$start_commit" ]; then
  start_commit=$(git rev-list -1 --first-parent --before="midnight 1 month ago" "$end_commit")
fi

if ! git rev-parse --quiet --verify "${start_commit}^{commit}" >/dev/null; then
  echo "::error::No commit to start from (got '$start_commit')"
  exit 1
fi

{
  echo "start_commit=$start_commit"
  echo "end_commit=$end_commit"
} >>"$GITHUB_OUTPUT"
echo "Generating newsletter for commits ${start_commit:0:7}..${end_commit:0:7}"
