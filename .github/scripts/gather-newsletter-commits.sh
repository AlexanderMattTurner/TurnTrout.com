#!/usr/bin/env bash
# Write the newsletter's commit and content-file lists to a directory, and
# commit_count (plus skip=true when it is zero) to GITHUB_OUTPUT.
# Usage: gather-newsletter-commits.sh OUTPUT_DIR
# Env: START_COMMIT, END_COMMIT
set -euo pipefail

out_dir="$1"

# Every author counts except the dependency and formatting bots.
git_log=(
  git log "${START_COMMIT}..${END_COMMIT}" --no-merges
  --perl-regexp '--author=^(?!(dependabot|github-actions)\[bot\])'
)

"${git_log[@]}" --format="%h %ad %s" --date=short >"$out_dir/commits.txt"
commit_count=$(wc -l <"$out_dir/commits.txt" | tr -d ' ')
echo "commit_count=$commit_count" >>"$GITHUB_OUTPUT"

if [ "$commit_count" -eq 0 ]; then
  echo "No new commits since last newsletter. Skipping."
  echo "skip=true" >>"$GITHUB_OUTPUT"
  exit 0
fi

"${git_log[@]}" --name-only --format= -- "website_content/*.md" | sort -u >"$out_dir/content_files.txt"
awk 'tolower($3) ~ /^(feat|feature|adds?|added)([^a-z]|$)/' "$out_dir/commits.txt" >"$out_dir/features.txt"
awk 'tolower($3) ~ /^fix(es|ed)?([^a-z]|$)/' "$out_dir/commits.txt" >"$out_dir/fixes.txt"

echo "Gathered $commit_count commits"
