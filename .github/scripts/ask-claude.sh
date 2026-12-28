#!/usr/bin/env bash
# Send a prompt file to Claude and print the text of the reply.
# Usage: ask-claude.sh MODEL PROMPT_FILE
# Env: ANTHROPIC_API_KEY
set -euo pipefail

model="$1"
prompt_file="$2"

if [ -z "$ANTHROPIC_API_KEY" ]; then
  echo "::error::ANTHROPIC_API_KEY secret is not set" >&2
  exit 1
fi

payload_file=$(mktemp)
response_file=$(mktemp)
trap 'rm -f "$payload_file" "$response_file"' EXIT

jq -n --arg model "$model" --rawfile prompt "$prompt_file" \
  '{model: $model, max_tokens: 16000, messages: [{role: "user", content: $prompt}]}' >"$payload_file"

# pin-exempt: an API reply has no digest to check
http_code=$(curl -sS --retry 3 --retry-connrefused --retry-delay 5 -o "$response_file" -w "%{http_code}" \
  https://api.anthropic.com/v1/messages \
  -H "Content-Type: application/json" \
  -H "x-api-key: $ANTHROPIC_API_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -d @"$payload_file")

if [ "$http_code" -ge 400 ]; then
  echo "::error::Claude API returned HTTP $http_code: $(cat "$response_file")" >&2
  exit 1
fi

if jq -e '.stop_reason == "max_tokens"' "$response_file" >/dev/null; then
  echo "::error::Claude's reply was cut off at the max_tokens limit" >&2
  exit 1
fi

# A reply can open with thinking blocks, which carry no text.
if ! jq -er '[.content[] | select(.type == "text") | .text] | join("") | select(. != "")' "$response_file"; then
  echo "::error::Claude API returned no content. Response: $(cat "$response_file")" >&2
  exit 1
fi
