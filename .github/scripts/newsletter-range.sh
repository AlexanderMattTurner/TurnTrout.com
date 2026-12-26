#!/usr/bin/env bash
# Write the newsletter's start_commit and end_commit to GITHUB_OUTPUT.
# Env: INPUT_COMMIT (optional override)
set -euo pipefail

# Default: last commit before Claude Code usage began (Jan 25 2026)
DEFAULT_COMMIT="71f1b32"

# Check for manual override
if [ -n "$INPUT_COMMIT" ]; then
  START_COMMIT="$INPUT_COMMIT"
else
  if [ -f .last-newsletter-commit ]; then
    START_COMMIT=$(cat .last-newsletter-commit)
  else
    START_COMMIT="$DEFAULT_COMMIT"
  fi
fi

# Validate that start commit exists in the repo
if ! git cat-file -t "$START_COMMIT" &>/dev/null; then
  echo "::error::START_COMMIT '$START_COMMIT' is not a valid git object"
  exit 1
fi

END_COMMIT=$(git rev-parse HEAD)

echo "start_commit=$START_COMMIT" >>"$GITHUB_OUTPUT"
echo "end_commit=$END_COMMIT" >>"$GITHUB_OUTPUT"
echo "Generating newsletter for commits ${START_COMMIT:0:7}..${END_COMMIT:0:7}"
