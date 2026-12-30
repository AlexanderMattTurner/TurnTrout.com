#!/usr/bin/env bash
# Check that the GitHub token used for template sync can push to this repository
# and has the 'workflow' scope (the scope is only enforceable for classic PATs;
# fine-grained PATs and GITHUB_TOKEN don't expose scopes via the API response
# header).
#
# Inputs (env):
#   TOKEN              GitHub token to inspect
#   GITHUB_REPOSITORY  owner/name of the repository to push to (set by Actions)

set -euo pipefail

: "${TOKEN:?TOKEN must be set}"
: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY must be set}"

# The endpoint `git push` contacts first. GitHub refuses it when the token has no
# write access to the repository, whatever access the token's owner has.
if ! PUSH_CHECK=$(curl --proto '=https' -sSf -o /dev/null -u "x-access-token:$TOKEN" \
  "https://github.com/${GITHUB_REPOSITORY}.git/info/refs?service=git-receive-pack" 2>&1); then
  if grep -qE 'error: 40[134]' <<<"$PUSH_CHECK"; then
    echo "::error::TEMPLATE_SYNC_TOKEN_ORG cannot push to ${GITHUB_REPOSITORY} (${PUSH_CHECK}). A fine-grained PAT needs resource owner '${GITHUB_REPOSITORY%%/*}', access to this repository, and 'Contents: Read and write'. Update the TEMPLATE_SYNC_TOKEN_ORG repository secret." >&2
  else
    echo "::error::Could not check whether TEMPLATE_SYNC_TOKEN_ORG can push to ${GITHUB_REPOSITORY}: ${PUSH_CHECK}" >&2
  fi
  exit 1
fi

# Capture stderr so a network error gets surfaced instead of silently producing
# an empty $HEADERS (which would misclassify a classic PAT as fine-grained).
if ! HEADERS=$(curl --proto '=https' -sSf -I -H "Authorization: token $TOKEN" \
  https://api.github.com/user 2>&1); then
  echo "::error::Could not query GitHub to validate TEMPLATE_SYNC_TOKEN_ORG scopes:" >&2
  echo "$HEADERS" >&2
  exit 1
fi

if grep -qi '^x-oauth-scopes:' <<<"$HEADERS"; then
  SCOPES=$(echo "$HEADERS" | grep -i '^x-oauth-scopes:' | sed 's/^[^:]*: //' | tr -d '\r\n')
  if grep -qx 'workflow' <<<"$(tr ',' '\n' <<<"$SCOPES" | sed 's/^ *//')"; then
    echo "Classic PAT has 'workflow' scope."
  else
    echo "::error::Classic TEMPLATE_SYNC_TOKEN_ORG lacks the 'workflow' scope, which GitHub requires to push changes to .github/workflows/ files. Add the 'workflow' scope to your PAT at https://github.com/settings/tokens and update the TEMPLATE_SYNC_TOKEN_ORG repository secret."
    exit 1
  fi
else
  echo "::warning::Token does not expose OAuth scopes (fine-grained PAT or GITHUB_TOKEN); skipping scope check. Manually verify that 'Workflows: Read and write' is granted on this token."
fi
