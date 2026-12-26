#!/usr/bin/env python3
"""
Build a single-page screenshot gallery from Playwright trace artifacts.

Usage: generate_visual_gallery.py <traces-dir> <report-dir>        [--run-id N]
[--pr-number N]

Walks ``traces-dir`` for ``*-actual.png`` (skipping ``*-retry*`` dirs), pairs
each with sibling ``*-expected.png`` / ``*-diff.png``, copies them into
``<report-dir>/gallery-images/``, and writes the gallery to ``<report-
dir>/index.html``. Any existing Playwright ``index.html`` is moved aside to
``report.html`` and linked from the gallery header.

When ``--run-id`` is supplied, the gallery shows an approve button. For a PR it
opens the approval checkbox in the PR's report comment; for main it opens the
approval workflow.

Each row shows expected / actual / diff side-by-side at full natural height.
Loading is strictly sequential: row N's images don't start fetching until every
image in row N-1 has finished loading (or errored). Keeps fetch parallelism
predictable on multi-hundred-row diffs.
"""

from __future__ import annotations

import argparse
import html
import sys
from dataclasses import dataclass
from pathlib import Path

from PIL import Image

ACTUAL_SUFFIX = "-actual.png"
EXPECTED_SUFFIX = "-expected.png"
DIFF_SUFFIX = "-diff.png"
REPO_URL = "https://github.com/AlexanderMattTurner/TurnTrout.com"
APPROVAL_WORKFLOW_URL = (
    f"{REPO_URL}/actions/workflows/update-visual-baselines.yaml"
)

_TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"
_CSS = (_TEMPLATES_DIR / "visual_gallery.css").read_text(encoding="utf-8")
_JS = (_TEMPLATES_DIR / "visual_gallery.js").read_text(encoding="utf-8")


@dataclass(frozen=True)
class Tile:
    """One failing screenshot: expected vs actual vs diff."""

    label: str
    expected: str | None
    actual: str | None
    diff: str | None


@dataclass(frozen=True)
class ApproveConfig:
    """The Visual Testing run, and its PR if any, that the gallery shows."""

    run_id: str
    pr_number: str | None = None


def _copy_if_exists(src: Path, dest_dir: Path, dest_name: str) -> str | None:
    """Convert src PNG to AVIF in dest_dir; return the AVIF filename, or None if
    src is missing."""
    if not src.exists():
        return None
    avif_name = Path(dest_name).with_suffix(".avif").name
    with Image.open(src) as img:
        img.save(dest_dir / avif_name, "AVIF", quality=50, speed=6)
    return avif_name


def collect_tiles(traces_dir: Path, images_dir: Path) -> list[Tile]:
    """Walk traces_dir for failing screenshots and copy them into images_dir."""
    images_dir.mkdir(parents=True, exist_ok=True)
    seen: set[str] = set()
    tiles: list[Tile] = []

    for actual in sorted(traces_dir.rglob(f"*{ACTUAL_SUFFIX}")):
        # Playwright re-runs failures under *-retry<N>/; skip so each test
        # contributes one tile.
        parent = actual.parent.name
        if "-retry" in parent:
            continue
        stem = actual.name[: -len(ACTUAL_SUFFIX)]
        key = f"{parent}/{stem}"
        if key in seen:
            continue
        seen.add(key)

        prefix = f"{parent}__{stem}"
        tiles.append(
            Tile(
                label=stem,
                expected=_copy_if_exists(
                    actual.with_name(f"{stem}{EXPECTED_SUFFIX}"),
                    images_dir,
                    f"{prefix}-expected.png",
                ),
                actual=_copy_if_exists(
                    actual, images_dir, f"{prefix}-actual.png"
                ),
                diff=_copy_if_exists(
                    actual.with_name(f"{stem}{DIFF_SUFFIX}"),
                    images_dir,
                    f"{prefix}-diff.png",
                ),
            )
        )

    tiles.sort(key=lambda t: t.label)
    return tiles


def _figure(images_subdir: str, kind: str, name: str | None) -> str:
    """Render one image cell, or a placeholder if the file is missing."""
    if name is None:
        inner = '<div class="placeholder">not captured</div>'
        cls = "cell missing"
    else:
        src = f"{images_subdir}/{html.escape(name)}"
        # `data-src` (not `src`) is set up-front; the gallery JS swaps it
        # in row-by-row so the next row only starts loading once the
        # previous row finishes. `loading="lazy"` would defeat that.
        inner = f'<a href="{src}"><img data-src="{src}" alt="{kind}"></a>'
        cls = "cell"
    return (
        f'<figure class="{cls}"><figcaption>{kind}</figcaption>{inner}</figure>'
    )


def _row(t: Tile, images_subdir: str) -> str:
    """Render one tile's linkable heading and its three image cells."""
    label = html.escape(t.label)
    cells = "".join(
        _figure(images_subdir, kind, name)
        for kind, name in (
            ("expected", t.expected),
            ("actual", t.actual),
            ("diff", t.diff),
        )
    )
    return (
        f'<section class="row" id="{label}">'
        f'<h3><a href="#{label}">{label}</a></h3>'
        f'<div class="cells">{cells}</div></section>'
    )


def _approve_panel(approve: ApproveConfig) -> str:
    """Render the approve button with the one step left to do on GitHub."""
    if approve.pr_number:
        url = f"{REPO_URL}/pull/{html.escape(approve.pr_number)}#approve-baselines"
        hint = (
            f"Tick the box for run {html.escape(approve.run_id)} in the PR "
            "comment. If it names another run, reload this gallery."
        )
    else:
        url = APPROVAL_WORKFLOW_URL
        hint = (
            "Select <strong>Run workflow</strong> on <code>main</code>. Blank "
            "fields approve the newest run on <code>main</code>; enter "
            f"<code>run_id</code> <code>{html.escape(approve.run_id)}</code> "
            "to approve exactly this gallery."
        )
    return (
        f'<p class="approve"><a href="{url}">Approve baselines</a>{hint}</p>\n'
    )


def render_html(
    tiles: list[Tile],
    images_subdir: str = "gallery-images",
    *,
    has_playwright_report: bool = True,
    approve: ApproveConfig | None = None,
    environment: str | None = None,
) -> str:
    """
    Build the gallery HTML page.

    If ``has_playwright_report`` is False, the header link to the full
    Playwright report is omitted to avoid a dead link.

    With approval metadata and failing tiles, show the approve button.

    ``environment`` is a free-text provenance note (trigger event, per-platform
    rendering environment) shown under the header so a reader can tell
    environment-drift diffs from code-change diffs at a glance.
    """
    body = "\n".join(_row(t, images_subdir) for t in tiles) or (
        '<p class="empty">No failing screenshots found.</p>'
    )
    count = len(tiles)
    plural = "" if count == 1 else "s"
    report_link = (
        ' · <a href="report.html">open full Playwright report</a>'
        if has_playwright_report
        else ""
    )
    approve_panel = (
        _approve_panel(approve) if approve is not None and tiles else ""
    )
    environment_note = (
        f'<p class="sub">{html.escape(environment)}</p>\n'
        if environment
        else ""
    )
    return (
        "<!DOCTYPE html>\n"
        '<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        "<title>Visual diff gallery</title>\n"
        f"<style>\n{_CSS}</style>\n</head>\n<body>\n"
        "<h1>Visual diff gallery</h1>\n"
        f'<p class="sub">{count} failing screenshot{plural} · '
        f"expected / actual / diff side-by-side · click any image to enlarge"
        f"{report_link}</p>\n"
        f"{environment_note}"
        f"{approve_panel}"
        f"{body}\n"
        '<div class="lb" id="lb"><img id="lbi" alt=""></div>\n'
        f"<script>\n{_JS}</script>\n"
        "</body>\n</html>\n"
    )


def install_as_index(report_dir: Path, gallery_html: str) -> None:
    """Make the gallery the landing page; preserve Playwright at report.html."""
    playwright_index = report_dir / "index.html"
    if playwright_index.exists():
        playwright_index.replace(report_dir / "report.html")
    (report_dir / "index.html").write_text(gallery_html, encoding="utf-8")


def main(
    traces_dir: Path,
    report_dir: Path,
    *,
    approve: ApproveConfig | None = None,
    environment: str | None = None,
) -> None:
    """Build the gallery and install it as index.html."""
    tiles = collect_tiles(traces_dir, report_dir / "gallery-images")
    page = render_html(
        tiles,
        has_playwright_report=(report_dir / "index.html").exists(),
        approve=approve,
        environment=environment,
    )
    # Keep gallery.html for backward-compatible deep links.
    (report_dir / "gallery.html").write_text(page, encoding="utf-8")
    install_as_index(report_dir, page)
    print(f"Wrote {report_dir / 'index.html'} with {len(tiles)} tiles")


def _parse_args(argv: list[str]) -> argparse.Namespace:
    """Parse the command-line arguments."""
    parser = argparse.ArgumentParser(
        description="Build a screenshot diff gallery from Playwright traces.",
    )
    parser.add_argument("traces_dir", type=Path)
    parser.add_argument("report_dir", type=Path)
    parser.add_argument(
        "--run-id",
        default=None,
        help="visual-testing run ID that the approve button is for",
    )
    parser.add_argument(
        "--pr-number",
        default=None,
        help="PR number, if this gallery is for a PR run (omit on main)",
    )
    parser.add_argument(
        "--environment",
        default=None,
        help="Provenance note (trigger event, per-platform rendering "
        "environment) shown under the gallery header",
    )
    return parser.parse_args(argv)


if __name__ == "__main__":
    args = _parse_args(sys.argv[1:])
    approve_cfg = (
        ApproveConfig(run_id=args.run_id, pr_number=args.pr_number)
        if args.run_id
        else None
    )
    main(
        args.traces_dir,
        args.report_dir,
        approve=approve_cfg,
        environment=args.environment,
    )
