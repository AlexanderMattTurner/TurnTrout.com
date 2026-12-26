"""Tests for gather_tag_catalog.py."""

from pathlib import Path

import pytest

from scripts import gather_tag_catalog
from scripts.gather_tag_catalog import Post
from scripts.tests.utils import run_cli


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "---\ntitle: \"A: B\"\ntags:\n  - ai\n  - 'x y'\n"
            "description: Words\naliases:\n  - not-a-tag\n---\ntitle: body\n",
            Post("A: B", "Words", ("ai", "x y")),
        ),
        ("---\ntitle: T\n---\n", Post("T", "", ())),
        ("---\ntags:\n  - ai\n---\n", Post("stem", "", ("ai",))),
        ("no frontmatter", Post("stem", "", ())),
        ("---\ntitle: unclosed\n", Post("stem", "", ())),
    ],
)
def test_parse_post(text: str, expected: Post) -> None:
    assert gather_tag_catalog.parse_post(text, "stem") == expected


def test_main_writes_taxonomy_and_catalog(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    content = tmp_path / "content"
    content.mkdir()
    (content / "a.md").write_text(
        f"---\ntitle: A\ntags:\n  - zeta\n  - ai\ndescription: {'d' * 200}\n---\n",
        encoding="utf-8",
    )
    (content / "b.md").write_text(
        "---\ntags:\n  - zeta\n---\n", encoding="utf-8"
    )
    (content / "c.md").write_text("plain", encoding="utf-8")

    run_cli(
        gather_tag_catalog.main,
        ["--content-dir", str(content), "--output-dir", str(tmp_path)],
    )

    assert (tmp_path / "taxonomy.txt").read_text(encoding="utf-8") == (
        "Total posts: 3\n\n   2  zeta\n   1  ai"
    )
    assert (tmp_path / "catalog.txt").read_text(encoding="utf-8") == (
        f"- A | tags: zeta, ai | {'d' * 160}\n"
        "- b | tags: zeta | \n"
        "- c | tags: (none) | "
    )
    assert capsys.readouterr().out == "Gathered 3 posts\n"
