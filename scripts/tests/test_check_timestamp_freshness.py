"""Tests for :mod:`scripts.check_timestamp_freshness`."""

from __future__ import annotations

import os
import subprocess
from pathlib import Path

import pytest

from .. import check_timestamp_freshness as freshness

_DAY = 86_400
_NOW = 1_800_000_000

# These tests commit only inside throwaway repos under tmp_path.
pytestmark = pytest.mark.allow_git_operations


def _commit(
    repo: Path,
    when: int,
    *,
    committer_email: str = "alex@example.com",
    author_name: str = "Alex",
) -> None:
    env = {
        "GIT_AUTHOR_NAME": author_name,
        "GIT_AUTHOR_EMAIL": "author@example.com",
        "GIT_AUTHOR_DATE": f"{when} +0000",
        "GIT_COMMITTER_NAME": "Committer",
        "GIT_COMMITTER_EMAIL": committer_email,
        "GIT_COMMITTER_DATE": f"{when} +0000",
        "PATH": os.environ["PATH"],
    }
    subprocess.run(
        ["git", "-C", str(repo), "commit", "--allow-empty", "-m", "c"],
        check=True,
        capture_output=True,
        env=env,
    )


def _init(path: Path) -> Path:
    path.mkdir()
    subprocess.run(
        ["git", "init", "-q", "-b", "main", str(path)],
        check=True,
        capture_output=True,
    )
    return path


@pytest.fixture()
def repos(tmp_path: Path) -> tuple[Path, Path]:
    return _init(tmp_path / "main"), _init(tmp_path / "timestamps")


def _commit_obj(
    when: int,
    *,
    committer_email: str = "alex@example.com",
    author_name: str = "Alex",
) -> freshness.Commit:
    return freshness.Commit("deadbeef", when, committer_email, author_name)


@pytest.mark.parametrize(
    ("committer_email", "author_name", "expected"),
    [
        ("alex@example.com", "Alex", True),
        ("noreply@github.com", "Alex", False),
        ("alex@example.com", "dependabot[bot]", False),
    ],
)
def test_is_stampable(
    committer_email: str, author_name: str, expected: bool
) -> None:
    commit = _commit_obj(
        _NOW, committer_email=committer_email, author_name=author_name
    )
    assert commit.is_stampable is expected


@pytest.mark.parametrize(
    ("commit_age_days", "expected_stale"),
    [
        (10, True),
        (3, True),  # exactly at the lag budget
        (2.9, False),  # still inside the grace window
    ],
)
def test_find_stale_commits_lag_boundary(
    commit_age_days: float, expected_stale: bool
) -> None:
    commit = _commit_obj(int(_NOW - commit_age_days * _DAY))
    stale = freshness.find_stale_commits(
        [commit], _NOW - 30 * _DAY, _NOW, max_lag_days=3
    )
    assert stale == ([commit] if expected_stale else [])


def test_find_stale_commits_ignores_commits_covered_by_a_proof() -> None:
    commit = _commit_obj(_NOW - 10 * _DAY)
    assert (
        freshness.find_stale_commits(
            [commit], _NOW - 5 * _DAY, _NOW, max_lag_days=3
        )
        == []
    )


def test_find_stale_commits_ignores_unstampable_commits() -> None:
    merge = _commit_obj(_NOW - 10 * _DAY, committer_email="noreply@github.com")
    assert (
        freshness.find_stale_commits(
            [merge], _NOW - 30 * _DAY, _NOW, max_lag_days=3
        )
        == []
    )


def test_list_commits_parses_git_log(repos: tuple[Path, Path]) -> None:
    main, _ = repos
    _commit(main, _NOW - 2 * _DAY)
    _commit(
        main,
        _NOW - _DAY,
        committer_email="noreply@github.com",
        author_name="gh[bot]",
    )

    newest, oldest = freshness.list_commits(main, "HEAD")

    assert (newest.committed_at, newest.is_stampable) == (_NOW - _DAY, False)
    assert (oldest.committed_at, oldest.is_stampable) == (
        _NOW - 2 * _DAY,
        True,
    )


def test_newest_proof_time(repos: tuple[Path, Path]) -> None:
    _, timestamps = repos
    _commit(timestamps, _NOW - 9 * _DAY)
    _commit(timestamps, _NOW - 8 * _DAY)
    assert freshness.newest_proof_time(timestamps) == _NOW - 8 * _DAY


def test_main_passes_when_proofs_are_current(
    repos: tuple[Path, Path], capsys: pytest.CaptureFixture[str]
) -> None:
    main, timestamps = repos
    _commit(main, int(_NOW - 10 * _DAY))
    _commit(timestamps, int(_NOW - 9 * _DAY))

    code = freshness.main(
        ["--repo", str(main), "--timestamps-repo", str(timestamps)]
    )

    assert code == 0
    assert capsys.readouterr().out.startswith("OK:")


def test_main_fails_when_timestamping_stopped(
    repos: tuple[Path, Path],
    capsys: pytest.CaptureFixture[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    main, timestamps = repos
    _commit(timestamps, _NOW - 120 * _DAY)
    _commit(main, _NOW - 100 * _DAY)
    _commit(main, _NOW - 50 * _DAY)
    monkeypatch.setattr(freshness.time, "time", lambda: _NOW)

    code = freshness.main(
        ["--repo", str(main), "--timestamps-repo", str(timestamps)]
    )

    out = capsys.readouterr().out
    assert code == 1
    assert "::error::Timestamping is behind" in out
    assert "2 commit(s)" in out
