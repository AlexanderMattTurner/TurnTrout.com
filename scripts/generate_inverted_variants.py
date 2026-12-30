"""
Generate HSL-lightness-inverted variants of assets labeled for dark-mode
inversion.

For each entry in ``.invert_labels.json`` with ``invert: true`` whose URL
resolves to a local file under ``--asset-directory``, write a sibling file
with the ``-inverted`` suffix (e.g. ``image.avif`` → ``image-inverted.avif``).
The client-side ``<picture>`` swap in ``accurateInvert.ts`` then references
the precomputed variant.

Raster images use a per-pixel HSL-lightness transform matching the live filter
in ``quartz/components/accurate-invert.svg``: for each channel ``x in {r,g,b}``,
``x' = x + 255 - max(r,g,b) - min(r,g,b)``. Alpha is preserved verbatim.

SVGs are XML-parsed and every color-bearing attribute/CSS declaration is
rewritten via ``colorsys.rgb_to_hls`` / ``hls_to_rgb`` (invert lightness).
"""

from __future__ import annotations

import argparse
import colorsys
import json
import logging
import re
from collections.abc import Iterator
from pathlib import Path
from typing import Final, NamedTuple
from urllib.parse import unquote, urlparse

# Stdlib ElementTree is used only to register XML namespaces and serialize
# our own build-time SVGs; untrusted parsing is delegated to defusedxml.
from xml.etree import ElementTree as ET  # skipcq: BAN-B405

import numpy as np
from defusedxml.ElementTree import parse as parse_svg
from PIL import Image

try:
    from . import compress
    from . import utils as script_utils
except ImportError:  # pragma: no cover
    import compress
    import utils as script_utils

INVERTED_SUFFIX: Final[str] = "-inverted"
_SVG_EXTENSIONS: Final[frozenset[str]] = frozenset(
    script_utils.INVERT_SVG_EXTENSIONS
)
INVERTIBLE_EXTENSIONS: Final[frozenset[str]] = frozenset(
    script_utils.INVERT_RASTER_EXTENSIONS + script_utils.INVERT_SVG_EXTENSIONS
) - frozenset({".gif"})
_DEFAULT_LABELS_PATH: Final[Path] = (
    Path(__file__).resolve().parent.parent
    / "quartz"
    / "plugins"
    / "transformers"
    / ".invert_labels.json"
)

logger = logging.getLogger(__name__)


def inverted_path(path: Path) -> Path:
    """The ``-inverted`` sibling of ``path``."""
    return path.with_name(f"{path.stem}{INVERTED_SUFFIX}{path.suffix}")


def is_inverted_path(path: Path) -> bool:
    """Whether ``path`` is itself an ``-inverted`` variant."""
    return path.stem.endswith(INVERTED_SUFFIX)


def invert_image_file(src: Path, dst: Path) -> None:
    """
    Write the HSL-lightness inversion of raster image ``src`` to ``dst``.

    Every mode is promoted to RGBA so the arithmetic is uniform, then demoted
    back to RGB if the source was opaque so formats without an alpha channel
    (JPEG) can save.
    """
    with Image.open(src) as im:
        # A palette ("P") or RGB image can still carry transparency via a
        # "transparency" info entry, which convert("RGBA") materializes into a
        # real alpha channel. Keying opacity off the mode alone would flatten
        # those transparent regions to a solid color, so consult the actual
        # alpha data instead.
        has_alpha = im.mode in ("RGBA", "LA", "PA") or "transparency" in im.info
        rgba = im.convert("RGBA")
    arr = np.array(rgba)
    rgb = arr[..., :3].astype(np.int16)
    delta = (255 - rgb.max(axis=-1) - rgb.min(axis=-1))[..., np.newaxis]
    arr[..., :3] = np.clip(rgb + delta, 0, 255).astype(np.uint8)
    output = Image.fromarray(arr, "RGBA")
    if not has_alpha:
        output = output.convert("RGB")
    output.save(dst, quality=compress.DEFAULT_IMAGE_QUALITY)


# --------------- SVG color inversion ---------------

_SVG_COLOR_ATTRS: Final[tuple[str, ...]] = (
    "fill",
    "stroke",
    "stop-color",
    "color",
    "flood-color",
    "lighting-color",
)

_HEX_RE = re.compile(r"^#(?P<digits>[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")
_RGB_RGBA_RE = re.compile(
    r"^rgba?\(\s*(?P<r>\d{1,3})\s*,\s*(?P<g>\d{1,3})\s*,\s*(?P<b>\d{1,3})"
    r"(?:\s*,\s*[\d.]+)?\s*\)$"
)


class _Rgb(NamedTuple):
    """An sRGB color with 0-255 channels."""

    red: int
    green: int
    blue: int


_CSS_NAMED_COLORS: Final[dict[str, _Rgb]] = {
    "black": _Rgb(0, 0, 0),
    "white": _Rgb(255, 255, 255),
    "red": _Rgb(255, 0, 0),
    "green": _Rgb(0, 128, 0),
    "blue": _Rgb(0, 0, 255),
    "yellow": _Rgb(255, 255, 0),
    "cyan": _Rgb(0, 255, 255),
    "magenta": _Rgb(255, 0, 255),
    "gray": _Rgb(128, 128, 128),
    "grey": _Rgb(128, 128, 128),
    "silver": _Rgb(192, 192, 192),
    "maroon": _Rgb(128, 0, 0),
    "olive": _Rgb(128, 128, 0),
    "lime": _Rgb(0, 255, 0),
    "aqua": _Rgb(0, 255, 255),
    "teal": _Rgb(0, 128, 128),
    "navy": _Rgb(0, 0, 128),
    "fuchsia": _Rgb(255, 0, 255),
    "purple": _Rgb(128, 0, 128),
    "orange": _Rgb(255, 165, 0),
}

_SKIP_TOKENS: Final[frozenset[str]] = frozenset(
    {"none", "currentcolor", "transparent", "inherit", "initial", "unset"}
)


def _parse_hex(digits: str) -> _Rgb:
    """Parse 3- or 6-digit hex color digits (without the ``#``)."""
    if len(digits) == 3:
        digits = "".join(digit * 2 for digit in digits)
    return _Rgb(
        int(digits[0:2], 16), int(digits[2:4], 16), int(digits[4:6], 16)
    )


def _parse_color(token: str) -> _Rgb | None:
    """Parse a named, hex, or ``rgb()``/``rgba()`` color; None for anything else
    (keywords, ``url(...)`` paint servers, unknown syntax)."""
    token = token.strip()
    low = token.lower()
    if low in _SKIP_TOKENS or low.startswith("url("):
        return None
    if low in _CSS_NAMED_COLORS:
        return _CSS_NAMED_COLORS[low]
    m = _HEX_RE.match(token)
    if m:
        return _parse_hex(m.group("digits"))
    m = _RGB_RGBA_RE.match(token)
    if m:
        return _Rgb(int(m.group("r")), int(m.group("g")), int(m.group("b")))
    return None


def invert_color_token(token: str) -> str | None:
    """Invert a color's HSL lightness, as hex; None if ``token`` is not a
    parseable color."""
    rgb = _parse_color(token)
    if rgb is None:
        return None
    r, g, b = (c / 255.0 for c in rgb)
    hue, lightness, sat = colorsys.rgb_to_hls(r, g, b)
    r2, g2, b2 = colorsys.hls_to_rgb(hue, 1.0 - lightness, sat)
    return f"#{round(r2 * 255):02x}{round(g2 * 255):02x}{round(b2 * 255):02x}"


_CSS_COLOR_PROP_RE = re.compile(
    r"(?<![\w-])(?P<prop>"
    + "|".join(re.escape(a) for a in _SVG_COLOR_ATTRS)
    + r")(?P<sep>\s*:\s*)(?P<value>\S[^;}'\"]*)",
    re.IGNORECASE,
)


def invert_css_colors(css: str) -> str:
    """Invert every color-property value in a CSS declaration list or
    stylesheet."""

    def _replace(m: re.Match[str]) -> str:
        inverted = invert_color_token(m.group("value").strip())
        if inverted is None:
            return m.group(0)
        return f"{m.group('prop')}{m.group('sep')}{inverted}"

    return _CSS_COLOR_PROP_RE.sub(_replace, css)


def _invert_element_colors(el: ET.Element) -> None:
    """Invert the colors in one SVG element's attributes, inline style, and (for
    <style>) stylesheet text."""
    for attr in _SVG_COLOR_ATTRS:
        val = el.get(attr)
        inverted = invert_color_token(val.strip()) if val is not None else None
        if inverted is not None:
            el.set(attr, inverted)
    style = el.get("style")
    if style:
        el.set("style", invert_css_colors(style))
    if el.text and (el.tag.endswith("}style") or el.tag == "style"):
        el.text = invert_css_colors(el.text)


def invert_svg_file(src: Path, dst: Path) -> None:
    """Write ``src`` to ``dst`` with every SVG color lightness-inverted."""
    ET.register_namespace("", "http://www.w3.org/2000/svg")
    ET.register_namespace("xlink", "http://www.w3.org/1999/xlink")
    tree = parse_svg(src)
    for el in tree.iter():
        _invert_element_colors(el)
    tree.write(dst, xml_declaration=True, encoding="unicode")


def _url_to_local_path(url: str, asset_dir: Path, base_url: str) -> Path | None:
    """
    Map a CDN URL to its file under ``asset_dir``; None for URLs not hosted on
    ``base_url``.

    URL-encoded segments (e.g. ``%20``) are decoded so the resulting path
    matches the on-disk filename.
    """
    if not url.startswith(f"{base_url}/"):
        return None
    relative = unquote(urlparse(url).path.lstrip("/"))
    return asset_dir / relative


def iter_invert_targets(
    labels: dict[str, dict[str, bool]],
    asset_dir: Path,
    base_url: str,
) -> Iterator[Path]:
    """Yield the local source of each asset labeled ``invert: true``."""
    for url, meta in labels.items():
        if not meta.get("invert"):
            continue
        local = _url_to_local_path(url, asset_dir, base_url)
        if (
            local is not None
            and local.is_file()
            and local.suffix.lower() in INVERTIBLE_EXTENSIONS
            and not is_inverted_path(local)
        ):
            yield local


def _needs_regeneration(src: Path, dst: Path, force: bool) -> bool:
    """Whether ``dst`` is missing, older than ``src``, or ``force`` is set."""
    if force or not dst.is_file():
        return True
    return dst.stat().st_mtime < src.stat().st_mtime


def generate_all(
    labels: dict[str, dict[str, bool]],
    asset_dir: Path,
    base_url: str,
    force: bool = False,
) -> tuple[int, int]:
    """
    Write the inverted variant of every labeled asset that lacks a fresh one.

    A failure to read or write any single image is logged and counted as skipped
    — one corrupt asset must not stop the rest of the build.

    Returns ``(generated, skipped)``.
    """
    generated = 0
    skipped = 0
    for src in iter_invert_targets(labels, asset_dir, base_url):
        dst = inverted_path(src)
        if not _needs_regeneration(src, dst, force):
            skipped += 1
            continue
        try:
            if src.suffix.lower() in _SVG_EXTENSIONS:
                invert_svg_file(src, dst)
            else:
                invert_image_file(src, dst)
        except (OSError, ValueError, ET.ParseError) as exc:
            logger.warning("Failed to invert %s: %s", src, exc)
            skipped += 1
            continue
        generated += 1
    return generated, skipped


def _build_arg_parser() -> argparse.ArgumentParser:
    """Build the command-line parser."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--labels-file",
        type=Path,
        default=_DEFAULT_LABELS_PATH,
        help="Path to .invert_labels.json (default: in-repo location).",
    )
    parser.add_argument(
        "--asset-directory",
        type=Path,
        required=True,
        help=(
            "Local directory whose layout mirrors the CDN bucket "
            "(e.g. ~/Downloads/website-media-r2 or quartz/static)."
        ),
    )
    parser.add_argument(
        "--base-url",
        default=script_utils.CDN_BASE_URL,
        help="CDN base URL that the labels' keys are rooted at.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Regenerate inverted variants even if newer than the source.",
    )
    return parser


def main(argv: list[str] | None = None) -> None:
    """Generate inverted variants for the assets named in the labels file."""
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    args = _build_arg_parser().parse_args(argv)
    if not args.asset_directory.is_dir():
        raise NotADirectoryError(args.asset_directory)
    labels = json.loads(args.labels_file.read_text(encoding="utf-8"))
    generated, skipped = generate_all(
        labels, args.asset_directory, args.base_url, force=args.force
    )
    logger.info(
        "Inverted variants: %d generated, %d skipped (up-to-date or unreadable).",
        generated,
        skipped,
    )


if __name__ == "__main__":  # pragma: no cover
    main()
