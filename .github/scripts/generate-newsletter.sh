#!/usr/bin/env bash
# Draft the newsletter with Claude from the data gathered in /tmp.
# Env: ANTHROPIC_API_KEY, COMMIT_COUNT, START_COMMIT, END_COMMIT
set -euo pipefail

# Read gathered data
COMMITS=$(head -200 /tmp/commits.txt)
FEATURES=$(cat /tmp/features.txt)
FIXES=$(cat /tmp/fixes.txt)
ARTICLES=$(cat /tmp/articles.md)

# Read the prompt template
PROMPT_TEMPLATE=$(cat .github/prompts/newsletter-prompt.md)

# Build the full prompt (note: no quotes around PROMPT_END to allow variable expansion)
cat >/tmp/full-prompt.md <<PROMPT_END
${PROMPT_TEMPLATE}

## Data for this newsletter

**Commit range:** ${START_COMMIT}..${END_COMMIT}
**Total commits:** ${COMMIT_COUNT}

### Recent commits (sample):
\`\`\`
${COMMITS}
\`\`\`

### Feature commits:
\`\`\`
${FEATURES:-None found}
\`\`\`

### Fix commits:
\`\`\`
${FIXES:-None found}
\`\`\`

### Modified/new articles:
${ARTICLES}

Please generate a newsletter draft based on this information. Focus on the most interesting and notable changes. Use the style from the "after" example.
PROMPT_END

bash .github/scripts/ask-claude.sh claude-sonnet-4-20250514 /tmp/full-prompt.md >/tmp/newsletter-draft.md
echo "Newsletter draft generated"
