#!/usr/bin/env python3
"""
Summarize the site's tags for the quarterly tag-suggestion prompt.

Writes ``taxonomy.txt`` (each tag and its post count) and ``catalog.txt`` (each
post's title, tags, and description). Uses only the standard library, so CI can
run it without installing dependencies.
"""

import argparse
import re
from collections import Counter
from pathlib import Path
from typing import NamedTuple

_FIELD_RE = re.compile(r"^(?P<key>title|description):\s*(?P<value>.*)$")
_TAGS_KEY_RE = re.compile(r"^tags:\s*$")
_TAG_ITEM_RE = re.compile(r"^\s*-\s+(?P<tag>.*)$")
_MAX_DESCRIPTION_LENGTH = 160


class Post(NamedTuple):
    """The frontmatter fields that the prompt shows for a post."""

    title: str
    description: str
    tags: tuple[str, ...]


def _unquote(value: str) -> str:
    return value.strip().strip("\"'")


def parse_post(text: str, default_title: str) -> Post:
    """Read a post's title, description, and block-style tag list."""
    fields = {"title": default_title, "description": ""}
    tags: list[str] = []
    end = text.find("\n---", 3)
    if not text.startswith("---") or end == -1:
        return Post(default_title, "", ())

    in_tags = False
    for line in text[3:end].splitlines():
        item = _TAG_ITEM_RE.match(line) if in_tags else None
        if item:
            tags.append(_unquote(item.group("tag")))
            continue
        in_tags = bool(_TAGS_KEY_RE.match(line))
        field = _FIELD_RE.match(line)
        if field:
            fields[field.group("key")] = _unquote(field.group("value"))
    return Post(fields["title"], fields["description"], tuple(tags))


def format_taxonomy(posts: list[Post]) -> str:
    """List every tag with its post count, most used first."""
    counts = Counter(tag for post in posts for tag in post.tags)
    ranked = sorted(counts.items(), key=lambda item: (-item[1], item[0]))
    lines = [f"Total posts: {len(posts)}", ""]
    return "\n".join(lines + [f"{count:4d}  {tag}" for tag, count in ranked])


def format_catalog(posts: list[Post]) -> str:
    """List every post on one line with its tags and shortened description."""
    return "\n".join(
        f"- {post.title} | tags: {', '.join(post.tags) or '(none)'}"
        f" | {post.description[:_MAX_DESCRIPTION_LENGTH]}"
        for post in posts
    )


def main(argv: list[str] | None = None) -> None:
    """Write the taxonomy and the catalog to the output directory."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--content-dir", type=Path, default=Path("website_content")
    )
    parser.add_argument("--output-dir", type=Path, default=Path("/tmp"))
    args = parser.parse_args(argv)

    posts = [
        parse_post(path.read_text(encoding="utf-8"), path.stem)
        for path in sorted(args.content_dir.glob("*.md"))
    ]
    for name, contents in (
        ("taxonomy.txt", format_taxonomy(posts)),
        ("catalog.txt", format_catalog(posts)),
    ):
        (args.output_dir / name).write_text(contents, encoding="utf-8")
    print(f"Gathered {len(posts)} posts")


if __name__ == "__main__":
    main()
