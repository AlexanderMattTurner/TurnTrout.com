#!/usr/bin/env bash
# Email /tmp/newsletter-draft.md through Resend.
# Env: RESEND_API_KEY, START_COMMIT, END_COMMIT
set -euo pipefail

if [ -z "$RESEND_API_KEY" ]; then
  echo "::error::RESEND_API_KEY secret is not set"
  exit 1
fi

DRAFT=$(cat /tmp/newsletter-draft.md)

# Build JSON payload with jq for proper escaping
jq -n \
  --arg from "Newsletter Bot <newsletter@turntrout.com>" \
  --arg to "alex@turntrout.com" \
  --arg subject "Newsletter Draft: ${START_COMMIT:0:7}..${END_COMMIT:0:7}" \
  --arg text "$DRAFT" \
  '{from: $from, to: [$to], subject: $subject, text: $text}' >/tmp/email.json

# curl-retry-ok: a resend after a lost reply would email the draft twice
# pin-exempt: an API reply has no digest to check
HTTP_CODE=$(curl -s -o /tmp/resend-response.json -w "%{http_code}" -X POST https://api.resend.com/emails \
  -H "Authorization: Bearer $RESEND_API_KEY" \
  -H "Content-Type: application/json" \
  -d @/tmp/email.json)

RESPONSE=$(cat /tmp/resend-response.json)
if [ "$HTTP_CODE" -ge 400 ]; then
  echo "::error::Resend API returned HTTP $HTTP_CODE: $RESPONSE"
  exit 1
fi

echo "Email sent (HTTP $HTTP_CODE): $RESPONSE"
