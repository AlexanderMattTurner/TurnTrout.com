"""
Upload files to R2 storage and update references in markdown files.

Expected environment variables:
    - ACCESS_KEY_ID_TURNTROUT_MEDIA
    - SECRET_ACCESS_TURNTROUT_MEDIA
    - S3_ENDPOINT_ID_TURNTROUT_MEDIA
"""

import re
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated

import cyclopts
from cyclopts import Parameter

try:
    from . import utils as script_utils
except ImportError:
    import utils as script_utils

R2_BASE_URL: str = script_utils.CDN_BASE_URL
R2_BUCKET_NAME: str = "turntrout"
_HOME_DIR = Path.home()
R2_MEDIA_DIR: Path = _HOME_DIR / "Downloads" / "website-media-r2"

_RED = "\033[91m"
_RESET = "\033[0m"

# Content types for extensions rclone may not map correctly.
_CONTENT_TYPES = {".svg": "image/svg+xml", ".vtt": "text/vtt"}


def get_r2_key(filepath: Path) -> str:
    """Drop everything up to and including 'quartz/', and any leading '/'."""
    return re.sub(r".*quartz/", "", str(filepath)).removeprefix("/")


def _is_missing_target_error(result: subprocess.CompletedProcess) -> bool:
    """
    Whether a failed ``rclone lsf`` means only that the target is absent.

    Rclone uses exit code 3 for a missing directory/object, and the message is
    stable across versions ("directory not found"); either signal is a clean
    miss.
    """
    stderr_lower = result.stderr.lower()
    return (
        result.returncode == 3
        or "not found" in stderr_lower
        or "no such" in stderr_lower
    )


def check_exists_on_r2(upload_target: str, verbose: bool = False) -> bool:
    """
    Whether ``upload_target`` (``remote:bucket/key``) exists in R2.

    Raises:
        RuntimeError: If rclone fails for any reason but a missing target.
    """
    script_utils.check_r2_env()
    _, _, path = upload_target.partition(":")
    bucket, _, key = path.partition("/")
    rclone_executable = script_utils.find_executable("rclone")

    # Query the single key rather than listing the whole bucket. `rclone lsf`
    # on an exact object path prints its basename on success; on a missing
    # path it exits with code 3 ("directory not found").
    result = subprocess.run(
        [rclone_executable, "lsf", "--files-only", f"r2:{bucket}/{key}"],
        capture_output=True,
        text=True,
        check=False,
    )

    if result.returncode == 0:
        # Match the basename exactly so a prefix-listing whose entries share
        # our key's leading path doesn't spuriously count as a hit.
        found = key.rsplit("/", 1)[-1] in result.stdout.splitlines()
    elif _is_missing_target_error(result):
        found = False
    else:
        raise RuntimeError(
            f"Failed to check existence of file in R2 "
            f"(exit {result.returncode}): {result.stderr.strip()[:300]}"
        )

    if verbose:
        status = "File found" if found else "No existing file found"
        print(f"{status} in R2: {upload_target}")
    return found


def update_markdown_references(
    file_path: Path,
    r2_address: str,
    references_dir: Path | None = None,
    verbose: bool = False,
) -> None:
    """
    Update references to a file in markdown files with its R2 URL.

    Args:
        file_path: The original file path.
        r2_address: The R2 URL to replace references with.
        references_dir: Dir to search for files to update references.
        verbose: Whether to print verbose output.
    """
    relative_original_path = script_utils.path_relative_to_quartz_parent(
        file_path
    )
    static_index = relative_original_path.parts.index("static")
    relative_subpath = Path(*relative_original_path.parts[static_index:])

    escaped_relative_subpath: str = re.escape(str(relative_subpath))
    pattern_prefix = r"(?<=[\(\"\[])((quartz|\.)?/)?"
    source_regex: str = rf"{pattern_prefix}{escaped_relative_subpath}"

    if verbose:
        print(f'Changing "{relative_subpath}" references to "{r2_address}"')

    # Don't git-ignore so we can update drafts
    for text_file_path in script_utils.get_files(
        references_dir, (".md",), use_git_ignore=False
    ):
        script_utils.update_markdown_file(
            text_file_path,
            lambda content: re.sub(source_regex, r2_address, content),
        )


def _download_from_r2(
    upload_target: str, target: Path
) -> None:  # pragma: no cover
    """Copy an R2 object to a local path."""
    rclone_args = ["rclone", "copyto", upload_target, str(target)]
    subprocess.run(rclone_args, check=True)


def _back_up_from_r2(upload_target: str) -> None:
    """Save an R2 object to the system temp directory before it is
    overwritten."""
    backup = Path(tempfile.gettempdir()) / Path(upload_target).name
    _download_from_r2(upload_target, backup)
    print(f"Downloaded backup from R2: {backup}")


def _copy_to_r2(file_path: Path, upload_target: str) -> None:
    """Copy a local file to R2 with its content type set."""
    rclone_args = ["rclone", "copyto", str(file_path), upload_target]
    content_type = _CONTENT_TYPES.get(file_path.suffix.lower())
    if content_type:
        rclone_args.extend(["--metadata-set", f"content-type={content_type}"])
    try:
        subprocess.run(rclone_args, check=True)
    except subprocess.CalledProcessError as e:
        raise RuntimeError(f"Failed to upload file to R2: {e}") from e


def upload_to_r2(
    file_path: Path,
    verbose: bool = False,
    overwrite_existing: bool = False,
) -> str:
    """
    Upload a file under ``quartz/`` to R2 and return its URL.

    A file already in R2 is left alone unless ``overwrite_existing`` is set.
    """
    if "quartz" not in file_path.resolve().parts:
        raise ValueError(f"{str(file_path)} does not contain 'quartz/'.")
    if not file_path.is_file():
        raise FileNotFoundError(f"File not found: {file_path}")
    script_utils.check_r2_env()

    r2_key = get_r2_key(script_utils.path_relative_to_quartz_parent(file_path))
    r2_url = f"{R2_BASE_URL}/{r2_key}"
    upload_target = f"r2:{R2_BUCKET_NAME}/{r2_key}"

    if check_exists_on_r2(upload_target, verbose):
        if not overwrite_existing:
            print(
                f"File '{r2_key}' already exists in R2. "
                "Use '--overwrite-existing' to overwrite."
            )
            return r2_url
        print(f"{_RED}Overwriting existing file in R2: {r2_key}{_RESET}")
        _back_up_from_r2(upload_target)

    if verbose:
        print(f"Uploading {file_path} to R2 with key: {r2_key}")
    _copy_to_r2(file_path, upload_target)
    return r2_url


def move_uploaded_file(
    file_path: Path,
    move_to_dir: Path = R2_MEDIA_DIR,
    verbose: bool = False,
) -> None:
    """
    Move an uploaded file to a new directory, preserving its relative path
    structure.

    Args:
        file_path (Path): The file to move.
        move_to_dir (Path): The directory to move the file to.
        verbose (bool): Whether to print verbose output.

    Raises:
        OSError: If the original file cannot be moved.
    """
    if verbose:
        print(f"Moving original file: {file_path}")

    git_root = script_utils.get_git_root()
    relative_path = file_path.absolute().relative_to(git_root)
    target_path = move_to_dir / relative_path
    target_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(file_path), str(target_path))


file_exts_to_upload = (".mp4", ".svg", ".avif", ".webm", ".vtt")


def upload_and_move(
    file_path: Path,
    verbose: bool = False,
    references_dir: Path | None = None,
    move_to_dir: Path | None = None,
    overwrite_existing: bool = False,
) -> None:
    """
    Upload a file to R2 storage, update references, and move the original file.

    Args:
        file_path (Path): The file to upload.
        verbose (bool): Whether to print verbose output.
        references_dir (Path): Dir to search for files to update references.
        move_to_dir (Path): The local dir to move the file to after upload.
        overwrite_existing (bool): Whether to overwrite existing files in R2.
    """
    r2_address: str = upload_to_r2(
        file_path,
        verbose=verbose,
        overwrite_existing=overwrite_existing,
    )
    update_markdown_references(
        file_path,
        r2_address=r2_address,
        references_dir=references_dir,
        verbose=verbose,
    )

    if not move_to_dir:
        return
    if not move_to_dir.exists():
        print(f"Warning: Directory does not exist: {move_to_dir}")
        return
    move_uploaded_file(file_path, move_to_dir=move_to_dir, verbose=verbose)


@Parameter(name="*")
@dataclass(frozen=True)
class _UploadOptions:
    """
    How to upload each file.

    Attributes:
        references_dir: Directory to search for files to update references
            (default: the repo's content directory).
        move_to_dir: Move file to directory after upload.
        overwrite_existing: Overwrite existing files in R2 if they already
            exist.
        verbose: Enable verbose output.
    """

    references_dir: Path | None = None
    move_to_dir: Path | None = None
    overwrite_existing: bool = False
    verbose: bool = False


def main(
    file: Path | None = None,
    *,
    upload_from_directory: Path | None = None,
    filetypes: Annotated[
        tuple[str, ...], Parameter(consume_multiple=1)
    ] = file_exts_to_upload,
    ignore_files: Annotated[
        tuple[str, ...], Parameter(consume_multiple=True)
    ] = (),
    options: _UploadOptions = _UploadOptions(),
) -> None:
    """
    Upload files to R2 storage and update references in markdown files.

    Args:
        file: File to upload.
        upload_from_directory: Upload all files of specified types from the
            given directory.
        filetypes: File types to upload when using --upload-from-directory.
        ignore_files: List of filenames to ignore (matches by basename).
    """
    files_to_upload: Sequence[Path] = []
    if upload_from_directory:
        all_files = script_utils.get_files(
            upload_from_directory,
            filetypes,
            use_git_ignore=False,  # several image dirs are git ignored
        )
        files_to_upload = [f for f in all_files if f.name not in ignore_files]
    elif file:
        files_to_upload = [file]
    else:
        error_msg = "Either --upload-from-directory or a file must be specified"
        sys.exit(error_msg)

    references_dir = options.references_dir or (
        script_utils.get_git_root() / script_utils.CONTENT_DIR_NAME
    )
    for file_to_upload in files_to_upload:
        upload_and_move(
            file_to_upload,
            verbose=options.verbose,
            references_dir=references_dir,
            move_to_dir=options.move_to_dir,
            overwrite_existing=options.overwrite_existing,
        )


if __name__ == "__main__":
    cyclopts.run(main)
