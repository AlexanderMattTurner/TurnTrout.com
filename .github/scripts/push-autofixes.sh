#!/usr/bin/env bash
# Commit whatever the shared autofixers changed and push it to BRANCH.
# Env: BRANCH
# allow-externalized-marker: no guard in this repo scans inline run: blocks for git commands
set -euo pipefail

git config --global user.name 'github-actions[bot]'
git config --global user.email 'github-actions[bot]@users.noreply.github.com'
# Only stage files the shared autofixers could have modified.
# ESLint --fix runs over the whole repo, so its targets are matched
# repo-wide by bare extension globs (a git pathspec like `*.ts`
# matches at any depth). The other fixers are scoped to specific
# trees; for those pass both `dir/*.ext` and `dir/**/*.ext`, since a
# `**` glob does NOT match top-level files.
git diff --name-only -z -- \
  '*.js' '*.jsx' '*.cjs' '*.mjs' '*.ts' '*.tsx' \
  'quartz/*.scss' 'quartz/**/*.scss' \
  'scripts/*.py' 'scripts/**/*.py' \
  '.github/scripts/*.py' '.github/scripts/**/*.py' \
  'website_content/*.md' 'website_content/**/*.md' |
  xargs -0 --no-run-if-empty git add --
if [[ -z $(git diff --cached --name-only) ]]; then
  echo "::notice::No formatting changes needed"
  exit 0
fi

# Prefer folding the fixes into the tip commit rather than adding a
# separate "style:" commit, so autofixes don't clutter history with
# an extra commit per push. --force-with-lease refuses if the
# remote moved since checkout, so a stale amend can't clobber a
# concurrent push; fall back to a normal commit (with the usual
# rebase-retry below) when that happens.
ORIG_HEAD=$(git rev-parse HEAD)
if git commit --amend --no-edit && timeout --kill-after=10 120 git push --force-with-lease; then
  echo "::notice::Amended tip commit with auto-fix formatting"
  exit 0
fi
echo "::warning::Amend+force-push was rejected (remote moved); falling back to a separate commit."
git reset --soft "$ORIG_HEAD"
git commit -m "style: auto-fix formatting [skip ci]"
# Retry rebase+push to absorb concurrent pushes (manual edits, update-dates).
# --autostash handles any unstaged residue from setup/formatter steps so
# the rebase doesn't trip on "You have unstaged changes".
# retry-loop-ok: each attempt rebases onto the new remote tip, so it is not a plain rerun
for attempt in 1 2 3; do
  if ! timeout --kill-after=10 120 git pull --rebase --autostash origin "$BRANCH"; then
    echo "::error::Rebase failed on attempt $attempt — aborting to avoid pushing broken state"
    git rebase --abort
    exit 1
  fi
  if timeout --kill-after=10 120 git push; then
    echo "::notice::Pushed auto-fix formatting commit (attempt $attempt)"
    exit 0
  fi
  echo "::warning::Push attempt $attempt failed; another commit may have landed. Retrying."
  sleep $((attempt * 2))
done
echo "::error::Failed to push after 3 attempts"
exit 1
