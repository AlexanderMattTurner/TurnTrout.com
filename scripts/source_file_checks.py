# pylint: disable=C0302
"""Check source files for issues, like invalid links, missing required fields,
etc."""

import argparse
import io
import json
import re
import shutil
import string
import subprocess
import sys
from collections.abc import Iterator, Mapping
from pathlib import Path
from typing import Literal, NamedTuple, TypedDict

import requests
from PIL import Image

# Add the project root to sys.path
# pylint: disable=wrong-import-position
sys.path.append(str(Path(__file__).parent.parent))
# skipcq: FLK-E402
from scripts import utils as script_utils  # noqa: E402

MetadataIssues = dict[str, list[str]]
PathMap = dict[str, Path]  # Maps URLs to their source files

_http_session = script_utils.http_session()
_CARD_REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/58.0.3029.110 Safari/537.36"
    )
}


class SiteIndex(TypedDict):
    """Cross-file data the per-file checks need, built once per run."""

    # Maps a permalink or alias to that post's sequence fields.
    sequence_data: dict[str, dict]
    # Maps every slug a page is served at to that page's title.
    slug_titles: dict[str, str]


class ForbiddenPatternConfig(TypedDict):
    """Configuration for a forbidden pattern check."""

    pattern: str
    ignore_math: bool
    ignore_code: bool


def check_required_fields(metadata: dict) -> list[str]:
    """Check for empty required metadata fields."""
    errors = []
    required_fields = ("title", "description", "tags", "permalink")

    if not metadata:
        errors.append("No valid frontmatter found")
        return errors

    for field in required_fields:
        if field not in metadata:
            errors.append(f"Missing {field} field")
        elif metadata[field] in (None, "", [], {}):
            errors.append(f"Empty {field} field")

    return errors


def check_publication_date(metadata: dict) -> list[str]:
    """Check that date_published exists (skips pages with hide_metadata)."""
    if not metadata or metadata.get("hide_metadata"):
        return []
    if not metadata.get("date_published"):
        return ["Missing or empty date_published field"]
    return []


# Keys that have a canonical casing and must not appear in any other form.
# Maps the wrong variant → the correct canonical key name.
_FORBIDDEN_KEY_VARIANTS: dict[str, str] = {
    "date-published": "date_published",
    "date-updated": "date_updated",
}


def check_frontmatter_key_casing(metadata: dict) -> list[str]:
    """Check that frontmatter keys use the canonical casing convention."""
    errors = []
    for bad_key, canonical in _FORBIDDEN_KEY_VARIANTS.items():
        if bad_key in metadata:
            errors.append(
                f"Frontmatter key '{bad_key}' should be '{canonical}'"
            )
    return errors


def check_cover_image_alt(metadata: dict) -> list[str]:
    """If a card_image is specified, card_image_alt must also be provided."""
    card_url = metadata.get("card_image")
    if not card_url:
        return []
    card_image_alt = metadata.get("card_image_alt") or ""
    if not str(card_image_alt).strip():
        return [f"Custom card_image ({card_url}) requires card_image_alt"]
    return []


def get_max_card_image_size_kb() -> int:
    """Get the max card image size from config."""
    return script_utils.load_shared_constants()["maxCardImageSizeKb"]


def _check_card_image_domain(card_url: str) -> list[str]:
    """Check if card_image is from assets.turntrout.com."""
    if not card_url.startswith("https://assets.turntrout.com/"):
        return [
            f"card_image must be from assets.turntrout.com, but found: {card_url}"
        ]
    return []


def _check_card_image_format(card_url: str) -> list[str]:
    """Check if card_image has valid format (JPEG or PNG)."""
    allowed_extensions = {".jpg", ".jpeg", ".png"}
    if not any(card_url.endswith(ext) for ext in allowed_extensions):
        return [
            f"card_image should use JPEG (.jpg or .jpeg) or PNG (.png) format, "
            f"but found: {card_url}"
        ]
    return []


def _check_card_image_accessibility(card_url: str) -> list[str]:
    """
    Check if card_image URL is accessible and under size limit.

    This check is best-effort: network/SSL issues should not crash long-running
    asset pipelines.
    """
    try:
        response = _http_session.head(
            card_url,
            timeout=30,
            allow_redirects=True,
            headers=_CARD_REQUEST_HEADERS,
        )
    except requests.RequestException as e:  # skipcq: PYL-W0706
        return [f"Failed to load card image URL '{card_url}': {str(e)}"]

    if not response.ok:
        return [
            f"Card image URL '{card_url}' returned status {response.status_code}"
        ]
    size_kb = int(response.headers.get("Content-Length") or 0) / 1024
    max_size_kb = get_max_card_image_size_kb()
    if size_kb > max_size_kb:
        return [
            f"card_image is {size_kb:.1f}KB, should be under {max_size_kb}KB: {card_url}"
        ]
    return []


def _check_card_image_dimensions(card_url: str) -> list[str]:
    """Check the image matches the og:image:width/height every page declares."""
    constants = script_utils.load_shared_constants()
    expected = (
        int(constants["cardImageWidth"]),
        int(constants["cardImageHeight"]),
    )
    error_prefix = f"Failed to read card image dimensions for '{card_url}'"
    try:
        response = _http_session.get(
            card_url, timeout=30, headers=_CARD_REQUEST_HEADERS
        )
        response.raise_for_status()
    except requests.RequestException as e:
        return [f"{error_prefix}: {e}"]
    try:
        with Image.open(io.BytesIO(response.content)) as image:
            actual = image.size
    except OSError as e:  # PIL raises UnidentifiedImageError, an OSError
        return [f"{error_prefix}: {e}"]

    if actual != expected:
        return [
            f"card_image is {actual[0]}x{actual[1]}, but og:image declares "
            f"{expected[0]}x{expected[1]}: {card_url}"
        ]
    return []


def check_card_image_url(card_url: str) -> list[str]:
    """
    Check a social card image URL.

    Records errors if:
    - Not from turntrout assets
    - Doesn't have PNG or JPEG extension
    - Over the size limit (link previews drop larger images)
    - URL is not accessible
    - Dimensions differ from the declared og:image:width/height
    """
    errors = [
        *_check_card_image_domain(card_url),
        *_check_card_image_format(card_url),
        *_check_card_image_accessibility(card_url),
    ]
    if errors:
        return errors
    return _check_card_image_dimensions(card_url)


def check_card_image(metadata: dict) -> list[str]:
    """Check the page's card_image, if it sets one."""
    card_url = metadata.get("card_image")
    if not card_url:
        return []
    return check_card_image_url(card_url)


def check_default_card_image() -> list[str]:
    """Check the fallback card shown for every page without a card_image."""
    default_url = script_utils.load_shared_constants()["defaultCardUrl"]
    return check_card_image_url(default_url)


def _report_default_card_image_errors() -> bool:
    """Print default-card errors; return whether there were any."""
    errors = check_default_card_image()
    if errors:
        print("\nDefault card image (config/constants.json defaultCardUrl):")
        for error in errors:
            print(f"  - {error}")
    return bool(errors)


def validate_video_tags(text: str) -> list[str]:
    """
    Validate that the video tag is valid.

    Returns:
        List of error messages for invalid video tags
    """
    issues = []
    for match in re.finditer(r"<video[^>]*\s(?:src|type)\s*=", text):
        issues.append(
            f"Video tag contains forbidden 'src' or 'type' attribute: {match.group()}"
        )
    return issues


def check_url_uniqueness(
    urls: set[str], existing_urls: PathMap, source_path: Path
) -> list[str]:
    """
    Check if any URLs (permalinks/aliases) have already been used.

    Args:
        urls: Set of URLs to check
        existing_urls: Map of known URLs to their file paths
        source_path: Path to file being checked

    Returns:
        List of error messages for duplicate URLs
    """
    errors = []
    for url in urls:
        if url in existing_urls:
            errors.append(f"URL '{url}' already used in: {existing_urls[url]}")
        else:
            existing_urls[url] = source_path
    return errors


def _aliases(metadata: dict) -> list:
    """The frontmatter ``aliases`` as a list (a scalar alias becomes a one-item
    list, so it isn't iterated character by character)."""
    aliases = metadata.get("aliases") or []
    return [aliases] if isinstance(aliases, str) else list(aliases)


def get_all_urls(metadata: dict) -> set[str]:
    """Extract all URLs (the permalink and aliases) from metadata."""
    urls = set(_aliases(metadata))
    if permalink := metadata.get("permalink"):
        urls.add(permalink)
    return urls


def check_invalid_md_links(text: str, file_path: Path) -> list[str]:
    """
    Check for invalid markdown links that don't start with '/'.

    Args:
        text: The text to check
        file_path: Path to the markdown file to check

    Returns:
        List of error messages for invalid links found
    """
    invalid_md_link_pattern = r"\]\([-A-Za-z_0-9:]+(\.md)?\)"
    errors = []

    matches = re.finditer(invalid_md_link_pattern, text)

    for match in matches:
        if (
            "shard-theory" in match.group() and "design.md" in file_path.name
        ):  # pragma: no cover
            continue  # I mention this checker, not a real broken link
        line_num = text[: match.start()].count("\n") + 1
        errors.append(
            f"Invalid markdown link at line {line_num}: {match.group()}"
        )

    return errors


def check_spaces_in_md_link_urls(text: str) -> list[str]:
    """
    Flag markdown link/image URLs that contain raw spaces.

    A space inside `](...)` makes the parser read the URL as ending at the
    space and try to treat the remainder as a link title. Since titles must be
    quoted, an unquoted URL with spaces is invalid and the whole construct
    renders as literal text. Spaces must be percent-encoded (`%20`).

    Valid forms are not flagged:
    - A quoted title after the URL: `[t](/url "the title")`
    - An angle-bracketed URL: `[t](</url with spaces>)`
    """
    stripped_text = remove_math(remove_code(text))
    errors = []
    # Capture the contents of the `(...)` in a `](...)` link target.
    for match in re.finditer(r"\]\((?P<target>[^()\n]*)\)", stripped_text):
        target = match.group("target")
        url_part, _, rest = target.partition(" ")
        if " " not in target:
            continue
        # Angle-bracketed URLs may legally contain spaces.
        if url_part.startswith("<"):
            continue
        # A quoted title after the URL is legal; only the URL itself is checked.
        if re.fullmatch(r"\"[^\"]*\"|'[^']*'|\([^)]*\)", rest.strip()):
            continue
        line_num = stripped_text[: match.start()].count("\n") + 1
        errors.append(
            f"Markdown link URL contains spaces at line {line_num} "
            f"(percent-encode them as %20): {match.group()}"
        )
    return errors


def check_latex_tags(text: str, file_path: Path) -> list[str]:
    r"""
    Check for \tag{ in markdown files, which should be avoided.

    Args:
        text: The text to check
        file_path: Path to the markdown file to check

    Returns:
        List of error messages for found LaTeX tags
    """
    # There's an innocuous use of LaTeX tags in design.md, so we'll ignore it
    if "design.md" in file_path.name:  # pragma: no cover
        return []

    tag_pattern = r"(?<!\\)\\tag\{"
    errors = []

    matches = re.finditer(tag_pattern, text)

    for match in matches:
        line_num = text[: match.start()].count("\n") + 1
        errors.append(f"LaTeX \\tag{{}} found at line {line_num}")

    return errors


def _slug_in_metadata(slug: str, target_metadata: dict) -> bool:
    is_alias = (
        target_metadata.get("aliases") and slug in target_metadata["aliases"]
    )
    return slug == target_metadata["permalink"] or bool(is_alias)


SequenceDirection = Literal["next", "prev"]
_DIRECTION_PAIRS: tuple[tuple[SequenceDirection, SequenceDirection], ...] = (
    ("next", "prev"),
    ("prev", "next"),
)


def check_post_titles(
    current_mapping: dict,
    target_mapping: dict,
    target_slug: str,
    direction: SequenceDirection,
) -> list[str]:
    """
    Check if post titles match between linked posts.

    Args:
        current_mapping: Metadata of the current post
        target_mapping: Metadata of the linked post (next/prev)
        target_slug: Permalink of the linked post
        direction: Direction of the link ('next' or 'prev')

    Returns:
        List of error messages for title mismatches
    """
    errors = []

    def _simplify_title(title: str) -> str:
        """Simplify a title by removing non-alphanumeric characters and
        converting to lowercase."""
        return re.sub(r"[^a-zA-Z0-9]+", "", title).lower()

    title_field = f"{direction}-post-title"
    if title_field in current_mapping:
        expected_title = current_mapping[title_field]
        actual_title = target_mapping.get("title", "")
        if _simplify_title(expected_title) != _simplify_title(actual_title):
            errors.append(
                f"{title_field} mismatch: expected '{expected_title}', "
                f"but {target_slug} has title '{actual_title}'"
            )

    return errors


def check_sequence_relationships(
    permalink: str, sequence_data: dict[str, dict]
) -> list[str]:
    """
    Check if next-post-slug and prev-post-slug relationships are bidirectional,
    and that {next,prev}-post-title fields match the actual titles.

    For example:
    - If post A has next-post-slug=B, then post B must have prev-post-slug=A
    - If post A has next-post-slug=B and next-post-title=X, then
        post B's title must be X
    """
    if not permalink or permalink not in sequence_data:
        raise ValueError(f"Invalid permalink {permalink}")

    errors: list[str] = []
    current_mapping = sequence_data[permalink]
    # Compute all valid identifiers (permalink and aliases) for the current post
    valid_ids = {
        key for key, value in sequence_data.items() if value is current_mapping
    }

    for key, target_field_prefix in _DIRECTION_PAIRS:
        slug_field = f"{key}-post-slug"
        if slug_field not in current_mapping:
            continue

        target_slug: str = current_mapping[slug_field]
        if target_slug not in sequence_data:
            errors.append(f"Could not find post with permalink {target_slug}")
            continue

        target_mapping = sequence_data[target_slug]
        target_slug_field = f"{target_field_prefix}-post-slug"
        target_slug_value = target_mapping.get(target_slug_field, "")

        if target_slug_value not in valid_ids:
            errors.append(
                f"Post {target_slug} should have "
                f"{target_slug_field}={permalink}; "
                f"currently has {target_slug_value}"
            )

        errors.extend(
            check_post_titles(current_mapping, target_mapping, target_slug, key)
        )

    return errors


def check_spaces_in_path(file_path: Path) -> list[str]:
    """Check if the file path contains spaces."""
    return ["File path contains spaces"] if " " in str(file_path) else []


def check_filename_lowercase(file_path: Path) -> list[str]:
    """
    Reject markdown filenames with uppercase letters.

    Uppercase characters in a content filename produce a per-filename HTML alias
    (`<Filename>.html`) alongside the canonical `<permalink>.html`. On case-
    insensitive filesystems (macOS APFS, default Windows NTFS), the two
    artifacts collapse into one when the build is extracted, and the alias
    redirect can clobber the canonical content non-deterministically.
    """
    if file_path.stem != file_path.stem.lower():
        return [f"Filename '{file_path.name}' must be lowercase."]
    return []


def check_table_alignments(text: str) -> list[str]:
    """
    Check if all markdown tables have explicit column alignments.

    By specifying alignment, table appearance is robust to CSS changes.

    Valid alignments: :---:, :---, ---:, :---:
    Invalid: ---, ----
    """
    errors = []

    column_pattern = r"\|\s*-+\s*\|"
    for line_num, line in enumerate(text.split("\n"), 1):
        if re.search(column_pattern, line):
            errors.append(
                f"Table column at line {line_num} missing alignment "
                f"(should be :---, ---:, or :---:)"
            )

    return errors


_REPLACEMENT_CHAR = "\uffff"  # Private use area character


def _blank_spans(
    text: str, block_pattern: str, inline_pattern: str, mark_boundaries: bool
) -> str:
    """
    Strip block spans and then inline spans from text.

    A multi-line block leaves its newlines behind so later line numbers still
    match the original text. Any other removed span becomes the boundary
    marker when ``mark_boundaries`` is set, and nothing otherwise.
    """
    replacement_char = _REPLACEMENT_CHAR if mark_boundaries else ""

    def replace_preserving_newlines(match: re.Match) -> str:
        newline_count = match.group(0).count("\n")
        return "\n" * newline_count if newline_count > 0 else replacement_char

    without_blocks = re.sub(
        block_pattern, replace_preserving_newlines, text, flags=re.DOTALL
    )
    return re.sub(inline_pattern, replacement_char, without_blocks)


def remove_code(text: str, mark_boundaries: bool = False) -> str:
    """Strip all code blocks and inline code (which never crosses a newline)."""
    return _blank_spans(
        text, r"```.*?```", r"(?<!\\)`[^`\n]*(?<!\\)`", mark_boundaries
    )


def remove_math(text: str, mark_boundaries: bool = False) -> str:
    """Strip all math blocks and inline math (which never crosses a newline)."""
    return _blank_spans(
        text,
        r"\$\$.*?\$\$",
        r"(?<!\\)\$[^$\n]*?(?<!\\)\$",
        mark_boundaries,
    )


# Either preceded by two backslashes or none, and then a brace.
_BRACE_REGEX = r"(^|(?<=\\\\)|(?<=[^\\]))[{}]"
# Ignore matching open/close braces at end of line.
_END_OF_LINE_BRACES_REGEX = r"{[^$`\\]*}\s*$"


def check_unescaped_braces(text: str) -> list[str]:
    """Check for unescaped braces outside code, math, and end-of-line brace
    pairs."""
    content_no_eol_braces = re.sub(
        _END_OF_LINE_BRACES_REGEX,
        "",
        text,
        flags=re.MULTILINE,
    )
    no_code_content = remove_code(content_no_eol_braces)
    stripped_content = remove_math(no_code_content)

    errors = []
    for match in re.finditer(_BRACE_REGEX, stripped_content, re.MULTILINE):
        # Get the line containing the match
        line_start = stripped_content.rfind("\n", 0, match.start()) + 1
        line_end = stripped_content.find("\n", match.start())
        if line_end == -1:  # Handle last line
            line_end = len(stripped_content)
        line = stripped_content[line_start:line_end]

        errors.append(f"Unescaped brace found in: {line.strip()}")

    return errors


_FORBIDDEN_PATTERNS: tuple[ForbiddenPatternConfig, ...] = (
    {
        "pattern": r'["")\]]\s+\.',
        "ignore_math": True,
        "ignore_code": True,
    },
    {
        "pattern": r"(?<=[A-Za-z\.,;:!?\$\}…])\s+\)",
        "ignore_math": False,
        "ignore_code": True,
    },
)


def check_no_forbidden_patterns(text: str) -> list[str]:
    """Check for forbidden patterns in text."""
    errors = []
    for config in _FORBIDDEN_PATTERNS:
        processed_text = text
        # `line_num` is derived from `processed_text`, so stripping below must
        # preserve newline counts for line numbers to match the original file.
        if config["ignore_code"]:
            processed_text = remove_code(processed_text, mark_boundaries=True)
        if config["ignore_math"]:
            processed_text = remove_math(processed_text, mark_boundaries=True)

        for match in re.finditer(config["pattern"], processed_text):
            line_num = processed_text[: match.start()].count("\n") + 1
            errors.append(
                f"Forbidden pattern found: {match.group()} on line {line_num}"
            )
    return errors


def check_stray_katex(text: str) -> list[str]:
    """Check for stray LaTeX commands outside of math/code blocks."""
    stripped_text = remove_math(remove_code(text))
    errors = []
    # This pattern finds a space followed by a backslash and a word.
    # e.g. " \command"
    pattern = r" (\\[a-zA-Z]+)"
    for match in re.finditer(pattern, stripped_text):
        errors.append(f"Stray LaTeX command found: {match.group().strip()}")
    return errors


# Matches a paired inline math span: `$...$`, not crossing a newline, with
# neither delimiter escaped. Mirrors the span-matching half of `remove_math`.
_INLINE_MATH_SPAN_RE = re.compile(r"(?<!\\)\$(?P<span>[^$\n]*?)(?<!\\)\$")
# LaTeX text-mode macros wrap literal prose inside math on purpose
# (e.g. `\text{layers}`); their contents don't count as "leaked" prose.
_TEXT_MACRO_RE = re.compile(
    r"\\(?:text|mathrm|textrm|textit|textbf|operatorname)\s*\{[^}]*\}"
)
_MAGNITUDE_WORD_RE = re.compile(
    r"\b(?:million|billion|trillion|thousand|percent|per cent)\b", re.IGNORECASE
)
# Sentence-trailing punctuation a word may carry, drawn from the stdlib
# punctuation set rather than a hand-picked literal so the character class
# has a single source of truth.
_SENTENCE_TRAILING_PUNCT = "".join(
    c for c in string.punctuation if c in ",.;:!?"
)
# A standalone, whitespace-delimited token that's purely Latin-alphabetic
# prose (with optional trailing punctuation), e.g. "requesting" or
# "requesting,". Requiring the whole token to be letters excludes LaTeX
# identifiers such as subscripts and function calls, which contain letter
# runs but aren't words.
_PLAIN_WORD_RE = re.compile(
    rf"^[{string.ascii_letters}]{{3,}}[{re.escape(_SENTENCE_TRAILING_PUNCT)}]?$"
)


def check_prose_inside_math(text: str) -> list[str]:
    """
    Check for inline math spans (`$...$`) whose contents look like prose that
    accidentally got wrapped in math delimiters, e.g. two independent dollar
    amounts in one sentence.

    KaTeX renders such spans without error, so they
    pass silently; the only symptom is glued-together, italicized output
    text. This is the inverse of `check_stray_katex`: LaTeX escaping out of
    math vs. prose leaking into it.
    """
    no_code_text = remove_code(text)
    no_display_math = re.sub(r"\$\$.*?\$\$", "", no_code_text, flags=re.DOTALL)
    errors = []
    for match in _INLINE_MATH_SPAN_RE.finditer(no_display_math):
        span = match.group("span")
        core = _TEXT_MACRO_RE.sub("", span)
        plain_words = [
            token
            for token in re.split(r"[\s,]+", core)
            if _PLAIN_WORD_RE.match(token)
        ]
        if _MAGNITUDE_WORD_RE.search(core):
            reason = "contains a magnitude word (million/billion/percent/…)"
        elif "\\" not in core and len(plain_words) >= 2:
            reason = "contains multiple plain-English words"
        else:
            continue
        errors.append(
            f"Prose found inside inline math (${span}$): {reason}. "
            "If this is currency or literal text, escape the dollar "
            'sign(s) as "\\$" instead of using math delimiters.'
        )
    return errors


# Indented block-level constructs that render correctly inside a `<dd>` and so
# do NOT need a `: ` prefix: list items, image/wikilink embeds, raw HTML,
# blockquotes, tables, and headings.
_NON_PROSE_CONTINUATION_RE = re.compile(
    r"""^(?:
        [-*+]\s        # bullet list item
        | \d+[.)]\s    # ordered list item
        | !\[          # image / ![[wikilink]] embed
        | <            # raw HTML block
        | >            # blockquote
        | \|           # table row
        | \#           # heading
    )""",
    re.VERBOSE,
)


def _is_indented_prose_continuation(line: str) -> bool:
    """
    True for an indented, non-blank continuation line that is prose.

    Indented prose merges into the preceding ``<dd>`` paragraph without a break
    (so it must instead start with ``: ``), whereas indented lists, embeds, and
    HTML render correctly inside the ``<dd>`` and are left alone.
    """
    if line[:1] not in (" ", "\t"):
        return False
    stripped = line.strip()
    return bool(stripped) and not _NON_PROSE_CONTINUATION_RE.match(stripped)


# A `: `-prefixed continuation whose body is a list item. Such a line renders as
# its own detached `<dd>`, splitting the sub-list from the definition it belongs
# to; the sub-list must instead be indented to stay inside the `<dd>`.
_COLON_PREFIXED_LIST_RE = re.compile(r"^: (?:[-*+]\s|\d+[.)]\s)")


def _is_colon_prefixed_list_continuation(line: str) -> bool:
    """True for a ``: ``-prefixed continuation line whose body is a list
    item."""
    return bool(_COLON_PREFIXED_LIST_RE.match(line))


def check_description_list_continuations(text: str) -> list[str]:
    """
    Check for improperly formatted description list continuations.

    In Markdown description lists, after a definition line (starting with `: `)
    and a blank line, the continuation must match its content:

    - **Prose** must start with `: ` (an indented prose paragraph otherwise
      merges into the preceding `<dd>` paragraph without a break).
    - **Sub-lists** must be indented (a `: `-prefixed list renders as its own
      detached `<dd>`, splitting the list from the definition it belongs to).

    Correct forms:
        : Definition text        : Definition text
        <blank line>             <blank line>
        : Prose continuation       - Indented sub-list item

    Code and math blocks are ignored during checking.
    """
    processed_text = remove_math(
        remove_code(text, mark_boundaries=True), mark_boundaries=True
    )
    lines = processed_text.split("\n")

    errors = []
    for index, (current, next_line, continuation) in enumerate(
        zip(lines, lines[1:], lines[2:])
    ):
        after_definition = current.startswith(": ") and not next_line.strip()
        if not after_definition:
            continue
        error = _continuation_error(continuation)
        if error is not None:
            errors.append(f"Line {index + 3}: {error}")
    return errors


def _continuation_error(line: str) -> str | None:
    """Describe how a line continuing a definition is misformatted, if it is."""
    if _is_indented_prose_continuation(line):
        return (
            "Description list continuation should start with `: `, not be "
            f"indented. Found: {line[:60]}..."
        )
    if _is_colon_prefixed_list_continuation(line):
        return (
            "Description list sub-list should be indented (2 spaces), not "
            f"start with `: `. Found: {line[:60]}..."
        )
    return None


def check_html_with_braces(text: str) -> list[str]:
    """Check for HTML elements followed by {style="..."}, which won't work as
    intended."""
    errors = []
    stripped_text = remove_math(remove_code(text))

    # Pattern to match HTML closing tag followed by {[^}]*="..."}
    # e.g. </video>{style="width:50%;"}
    pattern = r"</[a-zA-Z][^>]*>\s*\{[^}]+\}"

    for match in re.finditer(pattern, stripped_text):
        line_num = stripped_text[: match.start()].count("\n") + 1
        errors.append(
            f"HTML element with style braces at line {line_num}: "
            f"{match.group().strip()}"
        )

    return errors


def check_heading_links(text: str) -> list[str]:
    """
    Headings should not contain markdown links like [text](url).

    Instead, links should be moved to a "Subtitle:" line below the heading.
    """
    errors = []
    stripped_text = remove_code(text)
    # `[ \t]` (not `\s`) so the heading prefix can't consume newlines and
    # falsely match a link on a following paragraph when the heading itself
    # is empty after code-span stripping (e.g. `## \`pre-commit\``).
    pattern = r"^#{1,6}[ \t]+.*\[.*?\]\(.*$"

    for match in re.finditer(pattern, stripped_text, re.MULTILINE):
        line_num = stripped_text[: match.start()].count("\n") + 1
        heading_text = match.group().strip()
        errors.append(
            f"Heading contains markdown link at line {line_num}: {heading_text}"
        )

    return errors


# Sentence-case heading guard. See design.md ("Markdown syntax" checklist).
_HEADING_RE = re.compile(r"^#{1,6}[ \t]+(?P<text>.+?)[ \t]*$", re.MULTILINE)
_HEADING_WORD_RE = re.compile(r"[A-Za-z0-9][A-Za-z0-9'’\-≠=]*")
# `N: ...` headings are chapter / narrative titles, which keep title case.
_NUMBERED_CHAPTER_RE = re.compile(r"^\s*\\?\d+\\?:\s")
# Leading list enumerators (`1.`, `(2)`) whose following word starts a sentence.
_ENUMERATOR_RE = re.compile(r"^\s*(?:\(\d+\)|\d+\\?\.)\s+")
# A new sentence begins after each of these, so the next word may be capitalized.
_HEADING_SENTENCE_SPLIT_RE = re.compile(r"[:.!?]")
_POSSESSIVE_RE = re.compile(r"['’][a-z]+$")


def _load_heading_case_config() -> tuple[frozenset[str], frozenset[str]]:
    """Load proper-noun and whole-heading allowlists from
    ``heading_case.json``."""
    config_path = Path(__file__).parent.parent / "config" / "heading_case.json"
    data = json.loads(config_path.read_text(encoding="utf-8"))
    return frozenset(data["proper_nouns"]), frozenset(data["allowed_headings"])


_HEADING_PROPER_NOUNS, _HEADING_ALLOWLIST = _load_heading_case_config()


def _is_acronym_like(bare: str) -> bool:
    """Whether ``bare`` is an acronym (optionally pluralized or possessive) or
    an ACRONYM-prefixed compound such as POWER-seeking."""
    leading_segment = bare.split("-")[0]
    if leading_segment.isalpha() and leading_segment.isupper():
        return True
    core = bare.replace("-", "").rstrip("s")
    return bare.isupper() or (core.isalpha() and core.isupper())


def _heading_word_keeps_caps(word: str, proper_nouns: frozenset[str]) -> bool:
    """Whether a non-initial heading word may legitimately stay capitalized."""
    if any(char.isdigit() for char in word):
        return True  # model / version identifiers, e.g. GPT-2-XL, Llama-2-13B
    bare = _POSSESSIVE_RE.sub("", word.rstrip(".,?!:;"))
    if _is_acronym_like(bare):
        return True  # CSS, LLMs, AI's, POWER-seeking
    if not (word[0].isupper() and any(char.islower() for char in word)):
        return True  # not a Title-Case word in the first place
    return bare in proper_nouns


def _heading_case_offenders(
    heading: str, proper_nouns: frozenset[str]
) -> list[str]:
    """Title-Case words in ``heading`` that should be lowercase."""
    if _NUMBERED_CHAPTER_RE.match(heading):
        return []
    stripped = re.sub(r"\$[^$]*\$", " ", heading)
    stripped = re.sub(r"\[(?P<text>[^\]]*)\]\([^)]*\)", r"\g<text>", stripped)
    stripped = stripped.replace("~~", "").replace("*", "").replace("_", "")
    stripped = _ENUMERATOR_RE.sub("", stripped)
    offenders = []
    for segment in _HEADING_SENTENCE_SPLIT_RE.split(stripped):
        words = _HEADING_WORD_RE.findall(segment)
        for index, word in enumerate(words):
            if index == 0 or not word[0].isalpha():
                continue  # first word of each sentence may be capitalized
            if not _heading_word_keeps_caps(word, proper_nouns):
                offenders.append(word)
    return offenders


def check_heading_case(
    text: str,
    proper_nouns: frozenset[str] = _HEADING_PROPER_NOUNS,
    allowed_headings: frozenset[str] = _HEADING_ALLOWLIST,
) -> list[str]:
    """
    Headings should use sentence case, not Title Case.

    Flags ATX headings with non-initial Title-Case words. The first word of
    each sentence (after ``:`` ``.`` ``?`` ``!`` or a list enumerator),
    acronyms, model/version names, and listed proper nouns stay capitalized.
    ``N: ...`` chapter headings and headings in ``allowed_headings`` (titles
    of cited works, product names, quoted terms) are exempt.
    """
    errors = []
    stripped_text = remove_code(text)
    for match in _HEADING_RE.finditer(stripped_text):
        heading = match.group("text").strip()
        if heading in allowed_headings:
            continue
        offenders = _heading_case_offenders(heading, proper_nouns)
        if offenders:
            line_num = stripped_text[: match.start()].count("\n") + 1
            errors.append(
                f"Heading should be sentence case at line {line_num}: "
                f"{heading!r} (should be lowercase: {', '.join(offenders)})"
            )
    return errors


def extract_footnote_line_numbers(text: str) -> dict[str, int]:
    """
    Extract all footnote definitions from text.

    Returns:
        Dictionary mapping footnote names to their line numbers.
        If a footnote is defined multiple times, only the first occurrence
        is recorded.
    """
    # Detect definitions on the same code/math-stripped text as
    # `extract_footnote_references`, so a `[^name]:` inside a code/math block is
    # not a real definition. Stripping preserves newline counts (line numbers).
    stripped_text = remove_math(remove_code(text))
    definition_pattern = r"\[\^([^\]]+)\]:"
    definitions: dict[str, int] = {}
    for match in re.finditer(definition_pattern, stripped_text):
        # setdefault keeps only the first definition of each footnote
        line = stripped_text[: match.start()].count("\n") + 1
        definitions.setdefault(match.group(1), line)
    return definitions


def extract_footnote_references(text: str) -> dict[str, int]:
    """
    Extract all footnote references from text, excluding definitions and content
    in code/math blocks.

    Returns:
        Dictionary mapping footnote names to their reference counts
    """
    # Remove code and math blocks to avoid false positives
    stripped_text = remove_math(remove_code(text))

    reference_pattern = r"\[\^([^\]]+)\]"
    references: dict[str, int] = {}
    for match in re.finditer(reference_pattern, stripped_text):
        footnote_name = match.group(1)
        # Skip if this is a definition (has colon after it)
        match_end = match.end()
        if match_end < len(stripped_text) and stripped_text[match_end] == ":":
            continue
        references[footnote_name] = references.get(footnote_name, 0) + 1
    return references


def check_footnote_references(text: str) -> list[str]:
    """Check that each footnote is referenced exactly once."""
    errors = []
    definitions = extract_footnote_line_numbers(text)
    references = extract_footnote_references(text)

    # Check each definition is referenced exactly once
    for footnote_name, line_num in definitions.items():
        ref_count = references.get(footnote_name, 0)
        if ref_count == 0:
            errors.append(
                f"Footnote '{footnote_name}' is defined but never referenced "
                f"(line {line_num})"
            )
        elif ref_count > 1:
            errors.append(
                f"Footnote '{footnote_name}' is referenced {ref_count} times "
                f"(should be exactly once, defined at line {line_num})"
            )

    # Check for references to undefined footnotes
    for footnote_name in references:
        if footnote_name not in definitions:
            errors.append(
                f"Footnote '{footnote_name}' is referenced but never defined"
            )

    return errors


# A footnote definition's body is every later block indented at least this far;
# the first block indented less ends the footnote and renders as body content.
_FOOTNOTE_CONTINUATION_INDENT = 4
_HTML_COMMENT_RE = re.compile(r"<!--.*?-->", re.DOTALL)
_FENCE_RE = re.compile(r"^\s*(?P<fence>`{3,}|~{3,})")
# Constructs that start a new block even without a preceding blank line, so
# they cannot lazily continue a footnote's paragraph. Of the ordered lists,
# only one numbered 1 can interrupt a paragraph.
_PARAGRAPH_INTERRUPT_RE = re.compile(
    r"""^(?:
        [-*+]\s        # bullet list item
        | 1[.)]\s      # ordered list item
        | >            # blockquote
        | \|           # table row
        | \#{1,6}\s    # heading
        | \$\$         # display math
        | `{3,}|~{3,}  # fenced code
    )""",
    re.VERBOSE,
)
# A line that introduces what follows it ("Other factors we considered:").
_LEAD_IN_RE = re.compile(r":[_*]*\s*$")

_FootnoteLineKind = Literal[
    "inside", "under_indented", "after_lead_in", "follows", "ends"
]


def _indent_width(line: str) -> int:
    """Width of ``line``'s leading whitespace, counting a tab as four
    columns."""
    expanded = line.expandtabs(_FOOTNOTE_CONTINUATION_INDENT)
    return len(expanded) - len(expanded.lstrip(" "))


def _closes_fence(line: str, fence: str) -> bool:
    """True if ``line`` is a closing fence for a block opened by ``fence``: the
    same character, at least as many of them, and nothing else."""
    marker = line.strip()
    return len(marker) >= len(fence) and set(marker) == {fence[0]}


class _NonblankLine(NamedTuple):
    """
    A non-blank line of a document.

    ``after_break`` is True when the line follows a blank line or a closed code
    fence, so it cannot continue the previous paragraph.
    """

    number: int
    text: str
    after_break: bool


def _iter_nonblank_lines(text: str) -> Iterator[_NonblankLine]:
    """
    Yield each non-blank line.

    HTML comments are removed first (the site build strips them before parsing),
    so a line holding only a comment counts as blank. The opening line of a
    fenced code block is yielded; its body and closing fence are skipped.
    """
    without_comments = _HTML_COMMENT_RE.sub(
        lambda match: "\n" * match.group(0).count("\n"), text
    )
    open_fence = ""
    after_break = False
    for line_num, line in enumerate(without_comments.split("\n"), start=1):
        if open_fence:
            if _closes_fence(line, open_fence):
                open_fence = ""
                after_break = True
            continue
        if not line.strip():
            after_break = True
            continue
        fence = _FENCE_RE.match(line)
        open_fence = fence.group("fence") if fence else ""
        yield _NonblankLine(line_num, line, after_break)
        after_break = False


def _footnote_line_kind(
    line: str, after_break: bool, last_footnote_line: str
) -> _FootnoteLineKind:
    """
    Classify a line that comes after an open footnote definition.

    ``inside`` lines belong to the footnote; every other kind ends it.
    ``under_indented`` and ``after_lead_in`` are mistakes. ``follows`` is an
    unindented non-list block, which is a mistake only if the footnote's
    indentation resumes after it. ``ends`` is a heading or a list, which needs
    no further tracking: an indented paragraph after a list is a valid
    continuation of its last item.
    """
    indent = _indent_width(line)
    starts_block = after_break or bool(
        _PARAGRAPH_INTERRUPT_RE.match(line.lstrip())
    )
    if indent >= _FOOTNOTE_CONTINUATION_INDENT or not starts_block:
        return "inside"
    if indent > 0:
        return "under_indented"
    if _HEADING_RE.match(line):
        return "ends"
    if _LEAD_IN_RE.search(last_footnote_line):
        return "after_lead_in"
    return "ends" if _LIST_MARKER_RE.match(line) else "follows"


def check_footnote_continuation_indents(text: str) -> list[str]:
    """
    Check that content meant for a footnote is indented enough to stay in it.

    Under-indented content silently ends the footnote and renders as ordinary
    body text at that point in the article. Three shapes are flagged:

    - a new block indented fewer than four spaces after the definition;
    - an unindented block right after footnote text ending in a lead-in colon;
    - an unindented non-list block after the footnote, with the next block
      back at footnote indentation. (A list is exempt because an indented
      paragraph after it is a valid continuation of its last item.)
    """
    errors: list[str] = []
    open_name: str | None = None
    last_footnote_line = ""
    # (footnote name, line number) of the unindented non-list block that
    # directly follows a footnote, until the block after it is seen
    following_block: tuple[str, int] | None = None

    for line_num, line, after_break in _iter_nonblank_lines(text):
        definition = _FOOTNOTE_DEFINITION_RE.match(line)
        if definition:
            open_name, last_footnote_line = definition.group("name"), line
            following_block = None
            continue

        if open_name is None:
            if not (following_block and after_break):
                continue
            if _indent_width(line) >= _FOOTNOTE_CONTINUATION_INDENT:
                name, block_line = following_block
                errors.append(
                    f"Line {block_line}: unindented block falls out of "
                    f"footnote '{name}', which resumes at line {line_num}. "
                    f"Indent the block {_FOOTNOTE_CONTINUATION_INDENT} spaces."
                )
            following_block = None
            continue

        kind = _footnote_line_kind(line, after_break, last_footnote_line)
        if kind == "inside":
            last_footnote_line = line
            continue
        error = _footnote_exit_error(kind, line_num, line, open_name)
        if error is not None:
            errors.append(error)
        if kind == "follows":
            following_block = (open_name, line_num)
        open_name = None

    return errors


def _footnote_exit_error(
    kind: _FootnoteLineKind, line_num: int, line: str, footnote: str
) -> str | None:
    """Describe the mistake when ``line`` ends a footnote as ``kind``, if it is
    one."""
    indent_hint = f"Indent it {_FOOTNOTE_CONTINUATION_INDENT} spaces."
    if kind == "under_indented":
        return (
            f"Line {line_num}: footnote '{footnote}' continuation is "
            f"indented {_indent_width(line)} space(s), so it falls out "
            f"of the footnote. {indent_hint} Found: {line[:60]}..."
        )
    if kind == "after_lead_in":
        return (
            f"Line {line_num}: unindented block follows a lead-in colon "
            f"in footnote '{footnote}', so it falls out of the "
            f"footnote. {indent_hint} Found: {line[:60]}..."
        )
    return None


_NON_VOID_ELEMENTS = frozenset(
    {
        "iframe",
        "div",
        "span",
        "textarea",
        "script",
        "style",
        "canvas",
        "video",
        "audio",
        "table",
        "select",
        "object",
    }
)

_SELF_CLOSING_NON_VOID_RE = re.compile(
    r"<(" + "|".join(_NON_VOID_ELEMENTS) + r")\b[^>]*/\s*>",
    re.IGNORECASE,
)


def check_self_closing_non_void_elements(text: str) -> list[str]:
    """
    Check for self-closing syntax on non-void HTML elements.

    Elements like `<iframe ... />` cause parsing bugs because the browser treats
    them as unclosed tags, swallowing subsequent content.  Only void elements
    (`<img>`, `<br>`, `<hr>`, etc.) may use self-closing syntax.
    """
    errors: list[str] = []
    for match in _SELF_CLOSING_NON_VOID_RE.finditer(text):
        # Skip matches inside code blocks (indented 4+ spaces or fenced)
        line_start = text.rfind("\n", 0, match.start()) + 1
        line_prefix = text[line_start : match.start()]
        if line_prefix.startswith("    ") or line_prefix.startswith("\t"):
            continue

        line_num = text[: match.start()].count("\n") + 1
        tag_name = match.group(1)
        errors.append(
            f"Self-closing <{tag_name} .../> at line {line_num}"
            f" (use <{tag_name} ...></{tag_name}> instead)"
        )
    return errors


_SENTENCE_INITIAL_NUMERAL_IGNORE = "lint-ignore sentence-initial-numeral"

# Quotes and closing brackets permitted between a sentence boundary and the
# leading digit: a closing quotation mark from the prior sentence, or an
# opening quotation mark that begins the new one. Opening "(" and "[" are
# excluded so parenthetical labels ("(1)") and citations ("[2]") are not read
# as prose numerals.
_LEADING_QUOTE_CHARS = "\"'“”‘’)\\]"

_SENTENCE_INITIAL_START_RE = re.compile(
    r"^\s*[" + _LEADING_QUOTE_CHARS + r"]*\d"
)
# A leading "(?<!\.)" keeps an ASCII ellipsis ("...") from registering as a
# sentence boundary; a Unicode ellipsis ("…") is not in "[.!?]" to begin with.
_SENTENCE_INITIAL_MID_RE = re.compile(
    r"(?<!\.)([.!?])[ \t]+[" + _LEADING_QUOTE_CHARS + r"]*\d"
)
_TRAILING_WORD_RE = re.compile(r"(?P<word>[A-Za-z.]+)$")
# A bullet or numbered enumerator, with or without inline body: an item whose
# text wraps to the next line leaves only the marker (``1.``) on this line, and
# that bare enumerator is not sentence-initial prose.
_LIST_MARKER_RE = re.compile(r"^\s*(?:[-*+]|\d+[.)])(?:\s+|$)")
_FOOTNOTE_DEFINITION_RE = re.compile(r"^\[\^(?P<name>[^\]]+)\]:\s*")
# Leading markers that introduce authorial prose; each is stripped so the
# numeral check runs on the text the reader actually sees. A definition or
# subtitle line opens with ``:``.
_DEFINITION_PREFIX_RE = re.compile(r"^\s*:\s+")
_PROSE_MARKER_RES = (
    _FOOTNOTE_DEFINITION_RE,
    _LIST_MARKER_RE,
    _DEFINITION_PREFIX_RE,
)
# Lines that carry no authorial sentence-initial prose. Blockquotes (``>``,
# including ``[!quote]`` callouts) are verbatim quotations whose numerals must
# stay as written. Headings have their own style rule, table rows are data
# cells, and a leading ``![`` is a standalone image whose alt text is not body
# prose.
_NON_PROSE_PREFIXES = (">", "#", "|", "![")

# Abbreviations whose trailing period is not a sentence boundary, so a digit
# after them ("eq. 5", "e.g. 2", "Fig. 3") is not sentence-initial. Single
# letters and Roman numerals are excluded: they would suppress real boundaries
# ending in a capital letter ("Option B. 5 remain") more than they help.
_SENTENCE_END_ABBREVIATIONS = frozenset(
    """
    al et seq eq eqs ch chs fig figs no nos vol vols pp p pg pos sec secs
    thm thms def defs prop props lemma cor ref refs ie eg etc cf vs approx ca
    jan feb mar apr jun jul aug sep sept oct nov dec mr mrs ms dr prof
    inc cir
    """.split()
)


def _blank_frontmatter_lines(lines: list[str]) -> None:
    """
    Blank a leading YAML frontmatter block in place.

    Blanking (rather than removing) preserves line numbers for the body.
    """
    if lines[0] != "---":
        return
    for i in range(1, len(lines)):
        if lines[i].strip() == "---":
            for j in range(i + 1):
                lines[j] = ""
            return


def _prose_content(line: str) -> str | None:
    """
    Return the rendered-prose portion of a line, or ``None`` if it has none.

    Structural markers that introduce authorial prose are stripped so the
    numeral check runs on what the reader actually sees: list bullets, numbered
    enumerators, definition/subtitle colons, and footnote-definition labels.
    Markers nest (a definition line may hold a numbered list, an enumerator a
    sub-list), so they are peeled off repeatedly until prose remains. Lines that
    carry no authorial prose return ``None``: blockquotes (verbatim
    quotations), headings, table rows, and standalone images, including when
    such a marker surfaces only after an outer marker is peeled away.
    """
    stripped = line.strip()
    while True:
        if not stripped or stripped.startswith(_NON_PROSE_PREFIXES):
            return None
        for marker in _PROSE_MARKER_RES:
            match = marker.match(stripped)
            if match:
                stripped = stripped[match.end() :].strip()
                break
        else:
            return stripped


def check_sentence_initial_numerals(text: str) -> list[str]:
    """
    Flag Arabic numerals that begin a sentence in prose.

    English style spells out numbers that open a sentence ("Twenty-six people
    attended", not "26 people attended"). This flags a digit at the start of a
    sentence in any rendered authorial prose: paragraphs, list items, numbered
    list content, definition/subtitle lines, and footnote-definition bodies.

    The leading structural marker of each context is stripped first, so a list
    bullet or numbered enumerator (a Markdown number, kept as written) does not
    itself trip the check. Code and math are blanked before checking, so a
    numeral rendered from a $\\KaTeX$ equation is also fine. Headings (which
    have their own style rule), tables, standalone image alt text, and
    blockquotes (``[!quote]`` callouts and ``>`` quotations, where numerals are
    verbatim) are excluded, as is a digit following an ellipsis (a trailing-off
    continuation, not a new sentence). A line carrying the
    "<!-- lint-ignore sentence-initial-numeral -->" marker is skipped so a
    deliberate leading numeral (e.g. one that refers to a literal figure) can be
    kept with a one-line reason.
    """
    stripped_text = remove_math(
        remove_code(text, mark_boundaries=True), mark_boundaries=True
    )
    lines = stripped_text.split("\n")
    _blank_frontmatter_lines(lines)

    errors: list[str] = []
    for line_num, line in enumerate(lines, 1):
        if _SENTENCE_INITIAL_NUMERAL_IGNORE in line:
            continue
        content = _prose_content(line)
        if content is None:
            continue
        if _SENTENCE_INITIAL_START_RE.match(content):
            errors.append(
                f"Sentence-initial numeral at line {line_num}: {content[:60]}"
            )
            continue
        for match in _SENTENCE_INITIAL_MID_RE.finditer(content):
            if _ends_with_abbreviation(content[: match.start() + 1]):
                continue
            errors.append(
                f"Sentence-initial numeral at line {line_num}: "
                f"{content[max(0, match.start() - 20) : match.start() + 20]}"
            )
    return errors


def _ends_with_abbreviation(text: str) -> bool:
    """Whether ``text``'s final word is an abbreviation whose period does not
    end a sentence."""
    trailing = _TRAILING_WORD_RE.search(text)
    word = trailing.group("word").replace(".", "").lower() if trailing else ""
    return word in _SENTENCE_END_ABBREVIATIONS


_DATE_MONTH_NAMES = (
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "Jun",
    "Jul",
    "Aug",
    "Sept",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
)

# Month name (optionally abbreviated with a trailing period), a 1-2 digit day
# with an optional ordinal suffix, and a 4-digit year. The suffix is captured
# so callers can tell "26" from "26th" instead of just matching the date.
_DATE_WITHOUT_ORDINAL_RE = re.compile(
    r"\b(?:" + "|".join(_DATE_MONTH_NAMES) + r")\.?\s+"
    r"\d{1,2}(st|nd|rd|th)?,?\s+\d{4}\b"
)

# Blockquotes, headings, tables, raw HTML, and standalone images either quote
# an external source verbatim or render structured/non-prose data, so their
# dates are left as written.
_DATE_NON_PROSE_PREFIXES = (">", "#", "|", "<", "![")


def check_dates_missing_ordinal_suffix(text: str) -> list[str]:
    """
    Flag written-out dates ("Month Day, Year") whose day lacks an ordinal suffix
    ("st"/"nd"/"rd"/"th").

    The site's date convention spells the day ordinally ("January 26th, 2026"),
    so a bare cardinal day ("January 26, 2026") is a formatting bug.
    """
    stripped_text = remove_math(remove_code(text))
    errors = []
    for line_num, line in enumerate(stripped_text.split("\n"), 1):
        stripped_line = line.strip()
        if not stripped_line or stripped_line.startswith(
            _DATE_NON_PROSE_PREFIXES
        ):
            continue
        for match in _DATE_WITHOUT_ORDINAL_RE.finditer(line):
            if match.group(1) is None:
                errors.append(
                    f"Date missing ordinal suffix at line {line_num}: "
                    f"{match.group().strip()}"
                )
    return errors


_TITLE_BOUND_LINK_IGNORE = "lint-ignore title-bound-link"
_LINK_TITLE_SENTINEL: str = script_utils.load_shared_constants()[
    "linkTitleSentinel"
]

# A bare in-site link: `[text](/slug)`, with no `#anchor` and no link title.
_IN_SITE_LINK_RE = re.compile(
    r"(?<!!)\[(?P<text>[^\[\]]+)\]\((?P<url>/[^()\s#]*)\)"
)
# Link text wrapped entirely in one emphasis run, e.g. `[_A Work Title_](…)`.
_EMPHASIS_WRAPPED_RE = re.compile(
    r"^(?P<marker>[_*]{1,2})(?P<core>.+)(?P=marker)$"
)


def _title_comparison_key(text: str) -> str:
    """
    Casefold and drop everything but letters and digits.

    Typographic drift between a hand-copied link text and the target's
    frontmatter title—straight versus curly quotes, a trailing period pulled
    inside the brackets, a hyphen gained or lost—still compares equal, so a
    stale copy of the title is caught alongside an exact one.
    """
    return re.sub(r"[\W_]+", "", text.casefold())


def check_title_bound_links(
    text: str, slug_titles: Mapping[str, str]
) -> list[str]:
    """
    Flag bare in-site links whose text merely restates the target's title.

    Such a link is a hand-copied duplicate of a title the target page owns, so
    it silently goes stale when that page is retitled. Writing the ``@title``
    sentinel as the link text binds the text to the live title at build time
    instead. Anchored links are out of scope: their sentinel resolves against a
    heading, not the page title. A line carrying an HTML-comment marker naming
    this check is skipped, for the rare link whose literal text is the point.
    """
    stripped_text = remove_math(remove_code(text))
    lines = stripped_text.split("\n")
    _blank_frontmatter_lines(lines)

    errors: list[str] = []
    for line_num, line in enumerate(lines, 1):
        if _TITLE_BOUND_LINK_IGNORE in line:
            continue
        for match in _IN_SITE_LINK_RE.finditer(line):
            link_text, url = match.group("text"), match.group("url")
            if _LINK_TITLE_SENTINEL in link_text:
                continue
            core = link_text.strip()
            if emphasized := _EMPHASIS_WRAPPED_RE.match(core):
                core = emphasized.group("core")
            title = slug_titles.get(url.strip("/"))
            key = _title_comparison_key(core)
            if not key or not title:
                continue
            if key != _title_comparison_key(title):
                continue
            errors.append(
                f"Link text restates the title of {url} at line {line_num}: "
                f"{match.group()} — use "
                f"[{_LINK_TITLE_SENTINEL}]({url}) instead"
            )
    return errors


def check_file_data(
    metadata: dict,
    existing_urls: PathMap,
    file_path: Path,
    site_index: SiteIndex,
    *,
    check_publication_dates: bool = False,
) -> MetadataIssues:
    """
    Check a single file's metadata and content for various issues.

    Args:
        metadata: The file's frontmatter metadata
        existing_urls: Map of known URLs to their file paths
        file_path: Path to the file being checked
        site_index: Cross-file data the per-file checks need
        check_publication_dates: If True, also check that date_published exists

    Returns:
        Dictionary mapping check names to lists of error messages
    """
    text = file_path.read_text(encoding="utf-8")
    issues: MetadataIssues = {
        "required_fields": check_required_fields(metadata),
        "frontmatter_key_casing": check_frontmatter_key_casing(metadata),
        "cover_image_alt": check_cover_image_alt(metadata),
        "invalid_links": check_invalid_md_links(text, file_path),
        "spaces_in_link_urls": check_spaces_in_md_link_urls(text),
        "latex_tags": check_latex_tags(text, file_path),
        "table_alignments": check_table_alignments(text),
        "unescaped_braces": check_unescaped_braces(text),
        "video_tags": validate_video_tags(text),
        "forbidden_patterns": check_no_forbidden_patterns(text),
        "stray_katex": check_stray_katex(text),
        "prose_inside_math": check_prose_inside_math(text),
        "description_list_continuations": check_description_list_continuations(
            text
        ),
        "html_braces": check_html_with_braces(text),
        "heading_links": check_heading_links(text),
        "title_bound_links": check_title_bound_links(
            text, site_index["slug_titles"]
        ),
        "heading_case": check_heading_case(text),
        "footnote_references": check_footnote_references(text),
        "footnote_continuation_indents": check_footnote_continuation_indents(
            text
        ),
        "self_closing_non_void": check_self_closing_non_void_elements(text),
        "sentence_initial_numerals": check_sentence_initial_numerals(text),
        "dates_missing_ordinal_suffix": check_dates_missing_ordinal_suffix(
            text
        ),
        "invalid_filename": (
            check_spaces_in_path(file_path)
            + check_filename_lowercase(file_path)
        ),
    }

    if check_publication_dates:
        issues["publication_date"] = check_publication_date(metadata)
    if metadata:
        issues.update(
            _cross_file_issues(metadata, existing_urls, file_path, site_index)
        )
    return issues


def _cross_file_issues(
    metadata: dict,
    existing_urls: PathMap,
    file_path: Path,
    site_index: SiteIndex,
) -> MetadataIssues:
    """Check the frontmatter fields that must agree with other posts or remote
    assets."""
    issues: MetadataIssues = {}
    urls = get_all_urls(metadata)
    if urls:
        issues["duplicate_urls"] = check_url_uniqueness(
            urls, existing_urls, file_path
        )
    issues["post_slug_relationships"] = check_sequence_relationships(
        metadata.get("permalink", ""), site_index["sequence_data"]
    )
    issues["card_image"] = check_card_image(metadata)
    return issues


def print_issues(file_path: Path, issues: MetadataIssues) -> bool:
    """Print the non-empty sections of ``issues``; ``True`` when there were
    any."""
    sections = {name: errors for name, errors in issues.items() if errors}
    if not sections:
        return False
    print(f"\nIssues found in {file_path}:")
    for check_name, errors in sections.items():
        print(f"  {check_name}:")
        for error in errors:
            print(f"    - {error}")
    return True


def compile_scss(scss_file_path: Path) -> str:
    """Compile SCSS file to CSS string."""
    if not scss_file_path.exists():
        return ""

    styles_dir = scss_file_path.parent
    sass_path = shutil.which("sass")
    if sass_path is None:
        raise FileNotFoundError(
            "sass executable not found. Install it via pnpm."
        )

    result = subprocess.run(
        [sass_path, f"--load-path={styles_dir}", str(scss_file_path)],
        capture_output=True,
        text=True,
        check=True,
    )
    return result.stdout


_FONT_FACE_FAMILY_PATTERN = re.compile(
    r"""@font-face\s*\{[^}]*?
    font-family:\s*["']?(?P<family>.*?)["']?[;,]""",
    re.VERBOSE | re.DOTALL,
)

_FONT_FACE_SRC_PATTERN = re.compile(
    r"@font-face\s*\{[^}]*?"
    r"src:\s*url\(\s*[\"']?(?P<path>.*?)[\"']?\)\s*"
    r"(?:format\([^\)]*\)\s*)?"
    r"[^;]*;",
    re.DOTALL,
)


def check_font_files(css_content: str, base_dir: Path) -> list[str]:
    """
    Check if font files referenced in CSS exist.

    Args:
        css_content: Compiled CSS content
        base_dir: Base directory for resolving font paths

    Returns:
        List of missing font file paths
    """
    missing_fonts = []
    for match in _FONT_FACE_SRC_PATTERN.finditer(css_content):
        font_path = match.group("path")
        if font_path.startswith(("http:", "https:", "data:")):
            continue

        if font_path.startswith("/static/"):
            font_path = f"/quartz{font_path}"

        full_path = (base_dir / font_path.lstrip("/")).resolve()
        if not full_path.is_file():
            missing_fonts.append(font_path)

    return missing_fonts


# System and fallback fonts that need no @font-face declaration.
_SYSTEM_FONTS = frozenset(
    {
        "serif",
        "sans-serif",
        "monospace",
        "cursive",
        "fantasy",
        "system-ui",
        "ui-serif",
        "ui-sans-serif",
        "ui-monospace",
        "garamond",
        "times new roman",
        "courier new",
        "jetbrains mono",
    }
)

# A quoted font-family list assigned to a CSS custom property.
_FONT_VARIABLE_PATTERN = re.compile(
    r'--[^:]*?:\s*["\'](?P<fonts>.*?)["\']\s*(?:,|;)'
)


def _clean_font_name(name: str) -> str:
    """Lowercase a font name and drop its quotes and OpenType feature tags (e.g.
    ``:+swsh``, ``:smcp``)."""
    return name.strip().strip("\"'").lower().split(":")[0]


def check_font_families(css_content: str) -> list[str]:
    """
    Check if all referenced font families are properly declared.

    Args:
        css_content: Compiled CSS content

    Returns:
        List of undeclared font family names
    """
    declared_fonts = {
        _clean_font_name(match.group("family"))
        for match in _FONT_FACE_FAMILY_PATTERN.finditer(css_content)
    }
    missing_fonts = []
    for match in _FONT_VARIABLE_PATTERN.finditer(css_content):
        for font in match.group("fonts").split(","):
            font = _clean_font_name(font)
            if font not in _SYSTEM_FONTS and font not in declared_fonts:
                missing_fonts.append(f"Undeclared font family: {font}")
    return missing_fonts


def check_scss_font_files(scss_file_path: Path, base_dir: Path) -> list[str]:
    """
    Check SCSS file for font-related issues.

    Args:
        scss_file_path: Path to the SCSS file
        base_dir: Base directory for resolving font paths

    Returns:
        List of issues found (missing files and undeclared families)
    """
    try:
        css_content = compile_scss(scss_file_path)
    except (subprocess.CalledProcessError, FileNotFoundError) as e:
        error_msg = getattr(e, "stderr", str(e))
        print(f"Error compiling SCSS: {error_msg}")
        return [f"SCSS compilation error: {error_msg}"]

    missing_files = check_font_files(css_content, base_dir)
    undeclared_families = check_font_families(css_content)

    return missing_files + undeclared_families


_SEQUENCE_KEYS = (
    "title",
    "next-post-slug",
    "prev-post-slug",
    "next-post-title",
    "prev-post-title",
)


def build_sequence_data(markdown_files: list[Path]) -> dict[str, dict]:
    """Build a mapping of post slugs to their forward and previous post
    slugs."""
    all_sequence_data: dict[str, dict] = {}
    for file_path in markdown_files:
        metadata, _ = script_utils.split_yaml(file_path)
        if not metadata:
            continue
        slug_mapping = {
            key: metadata[key] for key in _SEQUENCE_KEYS if key in metadata
        }
        for slug in (metadata.get("permalink", ""), *_aliases(metadata)):
            if slug:
                all_sequence_data[slug] = slug_mapping
    return all_sequence_data


def build_slug_titles(markdown_files: list[Path]) -> dict[str, str]:
    """Map every slug a page is served at—filename stem, permalink, and each
    alias—to that page's title."""
    slug_titles: dict[str, str] = {}
    for file_path in markdown_files:
        metadata, _ = script_utils.split_yaml(file_path)
        title = metadata.get("title") if metadata else None
        if not title:
            continue
        for slug in (
            file_path.stem,
            metadata.get("permalink"),
            *_aliases(metadata),
        ):
            if slug:
                slug_titles[str(slug).strip("/")] = str(title)
    return slug_titles


def parse_args() -> argparse.Namespace:
    """Parse command line arguments."""
    parser = argparse.ArgumentParser(
        description="Check source files for issues."
    )
    parser.add_argument(
        "--check-publication-dates",
        action="store_true",
        help="Check that all posts have a date_published field (used in CI)",
    )
    return parser.parse_args()


def _check_markdown_files(
    git_root: Path, check_publication_dates: bool
) -> bool:
    """Check every published markdown file; ``True`` when any has issues."""
    markdown_files = list(
        script_utils.get_files(
            dir_to_search=git_root / script_utils.CONTENT_DIR_NAME,
            filetypes_to_match=(".md",),
            use_git_ignore=True,
            ignore_dirs=["templates", "drafts", "partials"],
        )
    )
    site_index: SiteIndex = {
        "sequence_data": build_sequence_data(markdown_files),
        "slug_titles": build_slug_titles(markdown_files),
    }
    existing_urls: PathMap = {}
    has_errors = False
    for file_path in markdown_files:
        metadata, _ = script_utils.split_yaml(file_path)
        if metadata:
            issues = check_file_data(
                metadata,
                existing_urls,
                file_path,
                site_index,
                check_publication_dates=check_publication_dates,
            )
            has_errors |= print_issues(file_path.relative_to(git_root), issues)
    return has_errors


def _report_missing_fonts(git_root: Path) -> bool:
    """Print font files fonts.scss references but the repo lacks; ``True`` when
    any are missing."""
    fonts_scss_path = git_root / "quartz" / "styles" / "fonts.scss"
    missing_fonts = check_scss_font_files(fonts_scss_path, git_root)
    if not missing_fonts:
        return False
    print("\nMissing font files:")
    for font in missing_fonts:
        print(f"  - {font}")
    return True


def main(check_publication_dates: bool = False) -> None:
    """Check source files for issues; exit 1 if any are found."""
    git_root = script_utils.get_git_root()
    reports = [
        _check_markdown_files(git_root, check_publication_dates),
        _report_default_card_image_errors(),
        _report_missing_fonts(git_root),
    ]
    if any(reports):
        sys.exit(1)


if __name__ == "__main__":
    args = parse_args()
    main(check_publication_dates=args.check_publication_dates)
