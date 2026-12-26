import re
import sys
from pathlib import Path
from typing import NamedTuple

# Assuming utils.py is accessible
try:
    # Attempt relative import if run as part of a package
    from .. import utils as script_utils
except ImportError:
    # Fallback for running as a script: Add parent dir (scripts) to sys.path
    script_dir = Path(__file__).parent
    parent_dir = script_dir.parent
    sys.path.insert(0, str(parent_dir))
    import utils as script_utils  # type: ignore


# Regex to find <video> tags
# Captures: attrs=attributes, inner=inner content
VIDEO_TAG_RE = re.compile(
    r"<video(?P<attrs>[^>]*)>(?P<inner>.*?)</video>", re.IGNORECASE | re.DOTALL
)

# Regex to find <source> tags within video content
# Captures: tag=full tag, src=src attribute value, type=type attribute value
SOURCE_TAG_RE = re.compile(
    r'(?P<tag><source[^>]*src=["\'](?P<src>[^"\']+)["\'][^>]*type=["\'](?P<type>[^"\']+)["\'][^>]*>)',
    re.IGNORECASE,
)

DESIRED_MP4_TYPE = "video/mp4; codecs=hvc1"


def _find_sources(video_content: str) -> list[dict[str, str]]:
    """Every <source> tag in the video, with its src, type and base type."""
    return [
        {
            "full_tag": full_tag,
            "src": src,
            "type": type_attr,
            "base_type": type_attr.split(";", 1)[0].lower(),
        }
        for full_tag, src, type_attr in (
            match.group("tag", "src", "type")
            for match in SOURCE_TAG_RE.finditer(video_content)
        )
    ]


def _last_tag_of_type(sources: list[dict[str, str]], base_type: str) -> str:
    """The full tag of the last source with ``base_type``."""
    return [s["full_tag"] for s in sources if s["base_type"] == base_type][-1]


def _with_desired_mp4_type(content: str, mp4_tag: str) -> tuple[str, str]:
    """Rewrite the MP4 tag's ``type`` to ``DESIRED_MP4_TYPE``, returning the new
    content and new tag."""
    updated_mp4_tag = re.sub(
        r'type=["\'][^"\']+["\']',
        lambda _match: f'type="{DESIRED_MP4_TYPE}"',
        mp4_tag,
        count=1,
    )
    return content.replace(mp4_tag, updated_mp4_tag), updated_mp4_tag


def _swap_tags(content: str, first: str, second: str) -> str:
    """Swap the first occurrences of two tags, via placeholders so neither
    replacement clobbers the other."""
    placeholder1 = "__TEMP_WEBM_PLACEHOLDER__"
    placeholder2 = "__TEMP_MP4_PLACEHOLDER__"
    content = content.replace(second, placeholder1, 1)
    content = content.replace(first, placeholder2, 1)
    content = content.replace(placeholder1, first, 1)
    return content.replace(placeholder2, second, 1)


def _first_of_type(
    sources: list[dict[str, str]], base_type: str
) -> dict[str, str] | None:
    """The first source with ``base_type``, or None."""
    return next((s for s in sources if s["base_type"] == base_type), None)


class _Mp4Normalization(NamedTuple):
    """
    The outcome of giving the MP4 source the desired ``type``.

    ``mp4_tag`` is the tag to use for ordering, empty when there is no MP4
    source.
    """

    content: str
    mp4_tag: str
    changed: bool


def _normalize_mp4_type(
    content: str, sources: list[dict[str, str]]
) -> _Mp4Normalization:
    """Give the MP4 source the desired ``type``."""
    mp4_source = _first_of_type(sources, "video/mp4")
    if mp4_source is None:
        return _Mp4Normalization(content, "", False)
    mp4_tag = _last_tag_of_type(sources, "video/mp4")
    if mp4_source["type"] == DESIRED_MP4_TYPE:
        return _Mp4Normalization(content, mp4_tag, False)

    print(
        f"      Updating MP4 type from '{mp4_source['type']}' to '{DESIRED_MP4_TYPE}'"
    )
    content, mp4_tag = _with_desired_mp4_type(content, mp4_source["full_tag"])
    return _Mp4Normalization(content, mp4_tag, True)


def _put_mp4_first(
    content: str, sources: list[dict[str, str]], mp4_tag: str
) -> tuple[str, bool]:
    """Swap the MP4 and WEBM sources when WEBM comes first; returns the content
    and whether it changed."""
    if not (
        _first_of_type(sources, "video/webm")
        and _first_of_type(sources, "video/mp4")
    ):
        return content, False

    webm_tag = _last_tag_of_type(sources, "video/webm")
    webm_pos = content.find(webm_tag)
    mp4_pos = content.find(mp4_tag)
    if webm_pos == -1 or mp4_pos == -1:
        print(
            "      Warning: Could not find original source tag positions for reordering check.",
            file=sys.stderr,
        )
        return content, False
    if webm_pos >= mp4_pos:
        return content, False

    print("      Ensuring MP4 source comes before WEBM source.")
    return _swap_tags(content, webm_tag, mp4_tag), True


def _process_video_content(
    video_content: str,
) -> tuple[str, bool]:
    """
    Process the inner content of a video tag.

    - Ensures the MP4 source has the correct type attribute.
    - Ensures the MP4 source comes before the WEBM source.

    Returns:
        The potentially modified video content and whether it changed.
    """
    sources = _find_sources(video_content)
    new_content, mp4_tag, type_fixed = _normalize_mp4_type(
        video_content, sources
    )
    new_content, reordered = _put_mp4_first(new_content, sources, mp4_tag)

    other_sources = [
        s for s in sources if s["base_type"] not in ("video/webm", "video/mp4")
    ]
    if other_sources:
        print(
            f"      Warning: Found other source types ({len(other_sources)}), modifications might be incomplete.",
            file=sys.stderr,
        )

    return new_content, type_fixed or reordered


def process_markdown_file(md_path: Path) -> None:
    """Finds video tags, checks source order and types, and updates markdown."""
    print(f"Processing: {md_path.name}")
    try:
        original_content = md_path.read_text(encoding="utf-8")
    except Exception as e:
        print(f"  Error reading file {md_path}: {e}", file=sys.stderr)
        return

    new_content = original_content
    file_modified = False
    offset = 0  # Keep track of index changes due to replacements

    for match in VIDEO_TAG_RE.finditer(original_content):
        video_attrs = match.group("attrs")
        video_inner_content = match.group("inner")
        start, end = match.span()
        current_start = start + offset
        current_end = end + offset

        print(f"  Found <video> tag at index {start}")

        updated_inner_content, content_modified = _process_video_content(
            video_inner_content
        )

        if content_modified:
            file_modified = True
            updated_video_tag = (
                f"<video{video_attrs}>{updated_inner_content}</video>"
            )
            # Replace in the potentially already modified new_content string
            new_content = (
                new_content[:current_start]
                + updated_video_tag
                + new_content[current_end:]
            )
            # Update offset for subsequent replacements
            offset += len(updated_video_tag) - (end - start)

    # Write the changes back to the file if modified
    if file_modified:
        print(f"  Writing changes to {md_path.name}")
        try:
            md_path.write_text(new_content, encoding="utf-8")
        except Exception as e:
            print(f"  Error writing changes to {md_path}: {e}", file=sys.stderr)
    else:
        print(f"  No changes needed for {md_path.name}")


def main() -> None:
    git_root = script_utils.get_git_root()
    content_dir = git_root / "website_content"
    if not content_dir.is_dir():
        print(
            f"Error: Content directory not found: {content_dir}",
            file=sys.stderr,
        )
        sys.exit(1)

    # Process only markdown files in the content directory
    md_files = script_utils.get_files(
        content_dir,
        (".md",),
        use_git_ignore=True,  # Respect .gitignore
    )

    print(f"Found {len(md_files)} markdown files in {content_dir}")

    for md_file in md_files:
        process_markdown_file(md_file)

    print("Script finished.")


if __name__ == "__main__":
    main()
