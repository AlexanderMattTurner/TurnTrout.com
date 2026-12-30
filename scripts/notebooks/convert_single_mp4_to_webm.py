import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Final

# Assuming compress.py, r2_upload.py, and utils.py are accessible
try:
    # Attempt relative import if run as part of a package
    from .. import compress, r2_upload
    from .. import utils as script_utils
except ImportError:
    # Fallback for running as a script: Add parent dir (scripts) to sys.path
    # This allows importing compress, r2_upload, utils directly
    script_dir = Path(__file__).parent
    parent_dir = script_dir.parent
    sys.path.insert(0, str(parent_dir))
    import compress  # type: ignore
    import r2_upload  # type: ignore
    import utils as script_utils  # type: ignore


# Constants from imported modules
R2_BASE_URL: Final[str] = r2_upload.R2_BASE_URL
R2_BUCKET_NAME: Final[str] = r2_upload.R2_BUCKET_NAME
R2_MEDIA_DIR: Final[Path] = r2_upload.R2_MEDIA_DIR
_DEFAULT_VP9_CRF: Final[int] = compress._DEFAULT_VP9_CRF

# Regex to find <video> tags with exactly one source tag pointing to an R2 MP4
# Captures parts needed for reconstruction.
VIDEO_TAG_RE = re.compile(
    # Group 1: Everything before the MP4 source tag + potential indentation
    r"(<video[^>]*>\s*)"
    # Group 2: The indentation before the source tag
    r"(\s*)"
    # Group 3: The MP4 source tag itself
    r"(<source[^>]*src=['\"]"  # Start of source tag
    r"(" + re.escape(R2_BASE_URL) + r"/[^>]*?\.mp4)"  # Group 4: MP4 URL
    r"['\"][^>]*>)"  # End of source tag
    # Group 5: Everything after the source tag until </video>
    r"(\s*(?!<source).*?</video>)",
    re.IGNORECASE | re.DOTALL,
)


def _rclone_copy(source: str, destination: str) -> None:
    subprocess.run(
        ["rclone", "copyto", source, destination],
        check=True,
        capture_output=True,
        text=True,
    )


def _generate_webm(mp4_key: str, webm_key: str) -> None:
    """Convert an MP4 on R2 to WEBM, storing it on R2 and in
    ``R2_MEDIA_DIR``."""
    with tempfile.TemporaryDirectory() as temp_dir:
        mp4_path = Path(temp_dir) / "video.mp4"
        webm_path = mp4_path.with_suffix(".webm")
        _rclone_copy(f"r2:{R2_BUCKET_NAME}/{mp4_key}", str(mp4_path))
        compress._run_ffmpeg_webm(mp4_path, webm_path, _DEFAULT_VP9_CRF)
        _rclone_copy(str(webm_path), f"r2:{R2_BUCKET_NAME}/{webm_key}")

        media_path = R2_MEDIA_DIR / webm_key
        media_path.parent.mkdir(parents=True, exist_ok=True)
        shutil.move(webm_path, media_path)


def _with_webm_source(match: re.Match) -> str:
    """The video block with a WEBM source added before its MP4 source, or
    unchanged if the WEBM could not be generated."""
    before_mp4_tag, indentation, mp4_source_tag, mp4_url, after_mp4_tag = (
        match.groups()
    )
    webm_url = mp4_url.replace(".mp4", ".webm")
    mp4_key, webm_key = (
        url.removeprefix(f"{R2_BASE_URL}/") for url in (mp4_url, webm_url)
    )
    if not r2_upload.check_exists_on_r2(f"r2:{R2_BUCKET_NAME}/{webm_key}"):
        print(f"  Generating {webm_key}")
        try:
            _generate_webm(mp4_key, webm_key)
        except (subprocess.CalledProcessError, OSError) as e:
            # rclone's own message is in stderr, which str(e) leaves out.
            detail = getattr(e, "stderr", None) or e
            print(f"  Skipping {mp4_url}: {detail}", file=sys.stderr)
            return match.group(0)

    return (
        f'{before_mp4_tag}{indentation}<source src="{webm_url}" type="video/webm">\n'
        f"{indentation}{mp4_source_tag}{after_mp4_tag}"
    )


def process_markdown_file(md_path: Path) -> None:
    """Finds MP4 videos, ensures WEBM versions exist, and updates markdown."""
    print(f"Processing: {md_path.name}")
    try:
        original_content = md_path.read_text(encoding="utf-8")
    except Exception as e:
        print(f"  Error reading file {md_path}: {e}", file=sys.stderr)
        return

    new_content = VIDEO_TAG_RE.sub(_with_webm_source, original_content)
    if new_content == original_content:
        return

    print(f"  Writing changes to {md_path.name}")
    try:
        md_path.write_text(new_content, encoding="utf-8")
    except Exception as e:
        print(f"  Error writing changes to {md_path}: {e}", file=sys.stderr)


def main() -> None:
    try:
        compress._check_dependencies()  # Checks ffmpeg, ffprobe, magick
        if not shutil.which("rclone"):
            raise RuntimeError("Error: Missing required tool: rclone.")
    except RuntimeError as e:
        print(f"Dependency check failed: {e}", file=sys.stderr)
        sys.exit(1)

    git_root = script_utils.get_git_root()
    content_dir = git_root / "website_content"
    if not content_dir.is_dir():
        print(
            f"Error: Content directory not found: {content_dir}",
            file=sys.stderr,
        )
        sys.exit(1)

    md_files = script_utils.get_files(
        content_dir, (".md",), use_git_ignore=False
    )

    for md_file in md_files:
        process_markdown_file(md_file)

    print("Script finished.")


if __name__ == "__main__":
    main()
