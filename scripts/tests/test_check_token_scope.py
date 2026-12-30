"""Tests for .github/scripts/check-token-scope.sh."""

import os
import subprocess
from pathlib import Path

import pytest

from .. import utils as script_utils

SCRIPT = (
    script_utils.get_git_root() / ".github" / "scripts" / "check-token-scope.sh"
)

# Stands in for curl: answers the push check and the scope check separately, and
# only when each call authenticates and fails on HTTP errors.
FAKE_CURL = """#!/usr/bin/env bash
case "$*" in
  *"-sSf "*"-u x-access-token:fake-token "*"https://github.com/some-org/some-repo.git/info/refs?service=git-receive-pack"*)
    [[ -z "$FAKE_PUSH_ERROR" ]] && exit 0
    echo "$FAKE_PUSH_ERROR" >&2
    exit 22 ;;
  *"-sSf "*"Authorization: token fake-token"*"https://api.github.com/user"*) printf '%b' "$FAKE_HEADERS" ;;
  *) echo "unexpected curl call: $*" >&2; exit 1 ;;
esac
"""


@pytest.mark.parametrize(
    ("push_error", "headers", "returncode", "message"),
    [
        (
            "curl: (22) The requested URL returned error: 403",
            "",
            1,
            "needs resource owner 'some-org'",
        ),
        (
            "curl: (6) Could not resolve host: github.com",
            "",
            1,
            "Could not check whether TEMPLATE_SYNC_TOKEN_ORG can push",
        ),
        ("", "HTTP/2 200\\r\\n", 0, "does not expose OAuth scopes"),
        (
            "",
            "x-oauth-scopes: repo, workflow\\r\\n",
            0,
            "has 'workflow' scope",
        ),
        ("", "x-oauth-scopes: repo\\r\\n", 1, "lacks the 'workflow' scope"),
    ],
)
def test_check_token_scope(
    tmp_path: Path, push_error: str, headers: str, returncode: int, message: str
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
            "TOKEN_SECRET_NAME": "TEMPLATE_SYNC_TOKEN_ORG",
            "FAKE_PUSH_ERROR": push_error,
            "FAKE_HEADERS": headers,
        },
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == returncode
    assert message in result.stdout + result.stderr
