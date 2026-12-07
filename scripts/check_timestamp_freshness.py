#!/usr/bin/env python3
"""
Fail when commit timestamping has silently stopped.

``.hooks/post-commit`` stamps each commit with OpenTimestamps and pushes the
proof to the ``.timestamps`` repo, but a failed stamp or push only writes to a
local ``worker.log``. This check closes that loop from the outside: once a proof
lands in ``.timestamps``, no later human-authored commit on the main repo may
wait longer than ``--max-lag-days`` for one of its own.

Commits GitHub or a bot creates server-side (PR merge commits, Dependabot,
Actions) never run the local hook, so they are not expected to have proofs.
"""

from __future__ import annotations

import argparse
import subprocess
import sys
import time
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

_SECONDS_PER_DAY = 86_400
_GITHUB_COMMITTER_EMAIL = "noreply@github.com"
_FIELD_SEP = "\x1f"


@dataclass(frozen=True)
class Commit:
    """A commit's identity, timing, and who made it."""

    sha: str
    committed_at: int
    committer_email: str
    author_name: str

    @property
    def is_stampable(self) -> bool:
        """Whether the local post-commit hook could have stamped this commit."""
        return (
            self.committer_email != _GITHUB_COMMITTER_EMAIL
            and not self.author_name.endswith("[bot]")
        )


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(
        ["git", "-C", str(repo), *args],
        check=True,
        capture_output=True,
        text=True,
    ).stdout


def list_commits(repo: Path, ref: str) -> list[Commit]:
    """List the commits reachable from ``ref``, newest first."""
    fmt = _FIELD_SEP.join(["%H", "%ct", "%ce", "%an"])
    commits = []
    for line in _git(repo, "log", f"--format={fmt}", ref).splitlines():
        sha, committed_at, committer_email, author_name = line.split(_FIELD_SEP)
        commits.append(
            Commit(sha, int(committed_at), committer_email, author_name)
        )
    return commits


def newest_proof_time(timestamps_repo: Path) -> int:
    """Return the commit time of the newest proof pushed to ``.timestamps``."""
    return int(_git(timestamps_repo, "log", "-1", "--format=%ct").strip())


def find_stale_commits(
    commits: Sequence[Commit],
    last_proof_at: int,
    now: int,
    max_lag_days: float,
) -> list[Commit]:
    """Return stampable commits made after the newest proof and older than the
    lag budget."""
    deadline = now - max_lag_days * _SECONDS_PER_DAY
    return [
        c
        for c in commits
        if c.is_stampable and last_proof_at < c.committed_at <= deadline
    ]


def _format_day(epoch: int) -> str:
    return time.strftime("%Y-%m-%d", time.gmtime(epoch))


def main(argv: Sequence[str] | None = None) -> int:
    """Exit 1 if stampable commits have gone unproven past the lag budget."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path.cwd())
    parser.add_argument("--timestamps-repo", type=Path, required=True)
    parser.add_argument("--ref", default="HEAD")
    parser.add_argument("--max-lag-days", type=float, default=3.0)
    args = parser.parse_args(argv)

    last_proof_at = newest_proof_time(args.timestamps_repo)
    stale = find_stale_commits(
        list_commits(args.repo, args.ref),
        last_proof_at,
        int(time.time()),
        args.max_lag_days,
    )
    if not stale:
        print(f"OK: newest proof is from {_format_day(last_proof_at)}.")
        return 0

    print(
        f"::error::Timestamping is behind: the newest proof in .timestamps is "
        f"from {_format_day(last_proof_at)}, but {len(stale)} commit(s) since "
        f"then (from {_format_day(stale[-1].committed_at)} to "
        f"{_format_day(stale[0].committed_at)}) are older than "
        f"{args.max_lag_days:g} days with no proof pushed.\n"
        "Check .git/ots-timestamps/worker.log in the clone that made them; "
        "the usual causes are a missing `ots`, no push access to .timestamps, "
        "or a sandbox whose git proxy does not authorize that repo."
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
