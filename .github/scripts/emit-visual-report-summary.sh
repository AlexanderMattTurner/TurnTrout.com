#!/usr/bin/env bash
# Append the visual-diff report links to the run summary.
# Env: PR_NUMBER, ARTIFACT_URL, CLOUDFLARE_OK, CLOUDFLARE_URL
set -euo pipefail

{
  echo "## Visual diff report"
  echo ""
  if [ "$CLOUDFLARE_OK" = "true" ]; then
    echo "- Diff gallery (skim view, expected/actual/diff side-by-side): $CLOUDFLARE_URL"
    echo "- Playwright report (per-test detail): $CLOUDFLARE_URL/report.html"
    echo ""
  fi
  echo "- Artifact: $ARTIFACT_URL"
  echo ""
  echo "### Approve baselines"
  echo ""
  if [ -n "$PR_NUMBER" ]; then
    echo "If the diffs are intended, tick the approval box in the [PR comment](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/pull/${PR_NUMBER}#approve-baselines)."
  else
    echo "If the diffs are intended, run [Update visual baselines](${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/workflows/update-visual-baselines.yaml) on \`main\`. Blank fields approve the newest run on \`main\`; enter \`run_id=${GITHUB_RUN_ID}\` to approve exactly this one."
  fi
} >>"$GITHUB_STEP_SUMMARY"
