#!/usr/bin/env bash
# Fold every shard's ./statuses/*.txt into has-any-failures, has-real-failures
# and environments, and write them to GITHUB_OUTPUT.
set -euo pipefail

any="false"
real="false"
shopt -s nullglob
files=(./statuses/*.txt)
if [ "${#files[@]}" -eq 0 ]; then
  # No status artifacts uploaded at all — surface as a real
  # failure rather than silently passing.
  any="true"
  real="true"
else
  for f in "${files[@]}"; do
    echo "--- $f"
    cat "$f"
    if grep -qx "has_any_failures=true" "$f"; then any="true"; fi
    if grep -qx "has_real_failures=true" "$f"; then real="true"; fi
  done
fi
echo "has-any-failures=$any" >>"$GITHUB_OUTPUT"
echo "has-real-failures=$real" >>"$GITHUB_OUTPUT"
echo "Aggregated: has-any-failures=$any has-real-failures=$real"

# Fold every shard's `environment=` provenance line into one
# semicolon-joined string here, so publish-visual-report can consume
# it as a job output instead of re-downloading and re-parsing the
# same status artifacts.
environments=""
if [ "${#files[@]}" -gt 0 ]; then
  # Only grep's "no line matched" (exit 1) is expected and swallowed;
  # a real error in sed/sort/paste still propagates via pipefail.
  environments=$({ grep -h "^environment=" "${files[@]}" || true; } |
    sed 's/^environment=//' | sort -u | paste -sd ';' - | sed 's/;/ · /g')
fi
echo "environments=${environments}" >>"$GITHUB_OUTPUT"
