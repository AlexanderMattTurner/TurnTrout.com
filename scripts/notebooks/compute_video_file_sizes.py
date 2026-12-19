"""Compute the size of WEBM files and their MP4 equivalents."""

import argparse
import tempfile
from pathlib import Path

import pandas as pd
import tqdm


def get_file_size(path: Path | None) -> int | None:
    """Size of ``path`` in bytes, or None if it is absent."""
    if path is None or not path.exists():
        return None
    return path.stat().st_size


def _parse_args() -> argparse.Namespace:
    """Parse command-line arguments."""
    parser = argparse.ArgumentParser(
        description="Analyze video compression ratios"
    )
    parser.add_argument(
        "--video_dir",
        type=Path,
        required=True,
        help="Directory containing video files (WEBM and MP4)",
    )
    return parser.parse_args()


def _group_videos(video_dir: Path) -> dict[str, dict[str, Path]]:
    """Map each video base name to its ``{"webm": path, "mp4": path}``."""
    video_files: dict[str, dict[str, Path]] = {}
    for video_path in tqdm.tqdm(list(video_dir.rglob("*.*"))):
        extension = video_path.suffix.lower()
        if extension in (".webm", ".mp4"):
            video_files.setdefault(video_path.stem, {})[extension[1:]] = (
                video_path
            )
    return video_files


def _size_row(base_name: str, paths: dict[str, Path]) -> dict | None:
    """One CSV row of sizes and their ratio, warning about a missing format;
    None if neither format exists."""
    webm_size = get_file_size(paths.get("webm"))
    mp4_size = get_file_size(paths.get("mp4"))
    if webm_size is None and mp4_size is None:
        print(f"Warning: No files found for base name {base_name}")
        return None
    if webm_size is None:
        print(f"Warning: WEBM file missing for {base_name}")
    elif mp4_size is None:
        print(f"Warning: MP4 file missing for {base_name}")

    ratio = None
    if webm_size is not None and mp4_size is not None and webm_size > 0:
        ratio = mp4_size / webm_size
    return {
        "filename_base": base_name,
        "webm_size": webm_size,
        "mp4_size": mp4_size,
        "mp4_to_webm_ratio": ratio,
    }


def _print_summary(df: pd.DataFrame) -> None:
    """Print the ratio statistics and total sizes."""
    df_complete = df.dropna(subset=["mp4_to_webm_ratio"])
    print("Summary Statistics (where both WEBM and MP4 exist):")
    if not df_complete.empty:
        print(
            f"Average MP4/WEBM ratio: {df_complete['mp4_to_webm_ratio'].mean():.2f}x"
        )
        print(
            f"Median MP4/WEBM ratio: {df_complete['mp4_to_webm_ratio'].median():.2f}x"
        )
    else:
        print("No pairs with both WEBM and MP4 found for ratio calculation.")

    print("Total Sizes (all found files):")
    print(f"Total WEBM size: {df['webm_size'].sum() / (1024 * 1024):.2f} MB")
    print(f"Total MP4 size: {df['mp4_size'].sum() / (1024 * 1024):.2f} MB")


def main() -> None:
    """Write per-video WEBM/MP4 sizes to a CSV and print a summary."""
    args = _parse_args()
    if not args.video_dir.is_dir():
        raise NotADirectoryError(f"'{args.video_dir}' is not a directory")

    print("Scanning for video files...")
    video_files = _group_videos(args.video_dir)
    print(f"Found {len(video_files)} unique video base names.")

    print("Calculating file sizes...")
    rows = [
        _size_row(base_name, paths)
        for base_name, paths in tqdm.tqdm(video_files.items())
    ]
    data = [row for row in rows if row is not None]
    if not data:
        print("No video pairs found to analyze.")
        return

    df = pd.DataFrame(data)
    output_path = Path(tempfile.gettempdir()) / "video_compression_stats.csv"
    df.to_csv(output_path, index=False)
    print(f"Results saved to {output_path}")
    _print_summary(df)


if __name__ == "__main__":
    main()
