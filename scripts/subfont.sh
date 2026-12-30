#!/usr/bin/env bash

set -e

# Only subset files that are larger than 1100 bytes
html_files=$(find public -type f -size +1100c -name "*.html")

# Count number of files
num_files=$(echo "$html_files" | wc -l)
echo "Subsetting fonts in $num_files files"

# Run subfont on all files with increased heap size (12GB).
# ubuntu-24.04 runners have 16GB RAM available. The "inject subset
# font-family into CSS/SVG" pass holds every page in memory at once, so the
# heap must exceed the whole site's working set.
# Note: this fork only emits woff2 and doesn't support font instancing.
# shellcheck disable=SC2086
# Prose keeps subfont's default font-display: swap (instant paint in the
# fallback serif on cold caches); KaTeX faces use font-display: block,
# since math in a fallback font is illegible rather than merely off-brand.
NODE_OPTIONS="--max-old-space-size=12288" pnpm exec subfont --root public/ $html_files --in-place --inline-css --no-recursive --debug

# shellcheck disable=SC2086
./scripts/block_katex_font_display.sh $html_files

# subfont rewrote index.css, so point the pages at the hash of its new contents.
stylesheet_hash=$(sha256sum public/index.css | cut -c1-10)
find public -type f -name "*.html" -exec sed -i "s|/index\.css?v=[0-9a-f]*|/index.css?v=$stylesheet_hash|g" {} +

# Refresh config/font_stats.md from the just-emitted subset woff2s so the
# design page picks up current sizes on the next build.
echo "Regenerating config/font_stats.md"
npx tsx scripts/gen_font_stats.ts
