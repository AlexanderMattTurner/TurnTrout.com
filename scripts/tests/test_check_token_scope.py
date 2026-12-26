"""Tests for .github/scripts/check-token-scope.sh."""

import os
import subprocess
from pathlib import Path

import pytest

SCRIPT = (
    Path(__file__).resolve().parents[2]
    / ".github"
    / "scripts"
    / "check-token-scope.sh"
)

# Stands in for curl: answers the push check and the scope check separately.
FAKE_CURL = """#!/usr/bin/env bash
case "$*" in
  *"https://github.com/some-org/some-repo.git/info/refs?service=git-receive-pack"*)
    [[ "$FAKE_CAN_PUSH" = "true" ]] && exit 0
    echo "curl: (22) The requested URL returned error: 403" >&2
    exit 22 ;;
  *"https://api.github.com/user"*) printf '%b' "$FAKE_HEADERS" ;;
  *) echo "unexpected curl call: $*" >&2; exit 1 ;;
esac
"""


@pytest.mark.parametrize(
    ("can_push", "headers", "returncode", "message"),
    [
        ("false", "", 1, "cannot push to some-org/some-repo"),
        ("false", "", 1, "resource owner 'some-org'"),
        ("true", "HTTP/2 200\\r\\n", 0, "does not expose OAuth scopes"),
        (
            "true",
            "x-oauth-scopes: repo, workflow\\r\\n",
            0,
            "has 'workflow' scope",
        ),
        ("true", "x-oauth-scopes: repo\\r\\n", 1, "lacks the 'workflow' scope"),
    ],
)
def test_check_token_scope(
    tmp_path: Path, can_push: str, headers: str, returncode: int, message: str
) -> None:
    curl = tmp_path / "curl"
    curl.write_text(FAKE_CURL, encoding="utf-8")
    curl.chmod(0o755)

    result = subprocess.run(
        ["bash", str(SCRIPT)],
        env={
            **os.environ,
            "PATH": f"{tmp_path}{os.pathsep}{os.environ['PATH']}",
            "TOKEN": "fake-token",
            "GITHUB_REPOSITORY": "some-org/some-repo",
            "FAKE_CAN_PUSH": can_push,
            "FAKE_HEADERS": headers,
        },
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == returncode
    assert message in result.stdout + result.stderr
