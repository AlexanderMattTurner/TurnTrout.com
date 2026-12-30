#!/usr/bin/env bash
# Print a PR's outstanding DeepSource issues and fail when there are any.
# Env: PR_NUMBER
set -euo pipefail

issues_json=$(deepsource issues --pr "$PR_NUMBER" --output json)
count=$(echo "$issues_json" | jq 'length')

if [ "$count" -eq 0 ]; then
  echo "DeepSource clean on PR #$PR_NUMBER."
  exit 0
fi

echo "::error::DeepSource has $count outstanding issue(s) on PR #$PR_NUMBER"
echo
echo "$issues_json" | jq -r '.[] | "  \(.path):\(.begin_line) [\(.issue_code)] \(.title)"'
echo
echo "Full JSON:"
echo "$issues_json" | jq .
{
  echo "## DeepSource: $count outstanding issue(s) on PR #$PR_NUMBER"
  echo
  echo '| File | Line | Code | Title |'
  echo '| --- | --- | --- | --- |'
  echo "$issues_json" | jq -r '.[] | "| \(.path) | \(.begin_line) | \(.issue_code) | \(.title) |"'
} >>"$GITHUB_STEP_SUMMARY"
exit 1
