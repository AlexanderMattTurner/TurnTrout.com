"""Tests for the shell scripts behind the monthly newsletter workflow."""

import json
import os
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

from scripts import utils as script_utils

# These tests drive git against throwaway tmp_path repos, never the project repo.
pytestmark = pytest.mark.allow_git_operations

SCRIPTS = script_utils.find_repo_root(Path(__file__)) / ".github" / "scripts"


def _run(
    script: str, *args: str, cwd: Path, **env: str
) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["bash", str(SCRIPTS / script), *args],
        cwd=cwd,
        env={"PATH": os.environ["PATH"], **env},
        capture_output=True,
        text=True,
        check=False,
    )


def _outputs(path: Path) -> dict[str, str]:
    return dict(
        line.split("=", 1)
        for line in path.read_text(encoding="utf-8").splitlines()
    )


@pytest.fixture(name="repo")
def _repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=repo, check=True)
    return repo


def _commit(
    repo: Path,
    subject: str,
    *,
    author: str = "Alex Turner",
    days_ago: int = 0,
    file: str = "code.ts",
) -> str:
    target = repo / file
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(subject, encoding="utf-8")
    date = (datetime.now(UTC) - timedelta(days=days_ago)).isoformat()
    identity = {
        f"GIT_{role}_{field}": value
        for role in ("AUTHOR", "COMMITTER")
        for field, value in (
            ("NAME", author),
            ("EMAIL", "a@example.com"),
            ("DATE", date),
        )
    }
    env = {"PATH": os.environ["PATH"], **identity}
    subprocess.run(["git", "add", "."], cwd=repo, env=env, check=True)
    subprocess.run(
        ["git", "-c", "commit.gpgsign=false", "commit", "-qm", subject],
        cwd=repo,
        env=env,
        check=True,
    )
    return subprocess.run(
        ["git", "rev-parse", "HEAD"],
        cwd=repo,
        capture_output=True,
        text=True,
        check=True,
    ).stdout.strip()


def test_range_defaults_to_the_past_month(repo: Path, tmp_path: Path) -> None:
    _commit(repo, "ancient", days_ago=90)
    start = _commit(repo, "before the window", days_ago=35)
    _commit(repo, "inside the window", days_ago=20)
    end = _commit(repo, "latest")

    output = tmp_path / "output"
    result = _run("newsletter-range.sh", cwd=repo, GITHUB_OUTPUT=str(output))

    assert result.returncode == 0, result.stderr
    assert _outputs(output) == {"start_commit": start, "end_commit": end}


def test_range_honors_the_override(repo: Path, tmp_path: Path) -> None:
    start = _commit(repo, "ancient", days_ago=90)
    end = _commit(repo, "latest")

    output = tmp_path / "output"
    result = _run(
        "newsletter-range.sh",
        cwd=repo,
        GITHUB_OUTPUT=str(output),
        INPUT_COMMIT=start,
    )

    assert result.returncode == 0, result.stderr
    assert _outputs(output) == {"start_commit": start, "end_commit": end}


@pytest.mark.parametrize("override", ["", "deadbeef"])
def test_range_fails_without_a_start(
    repo: Path, tmp_path: Path, override: str
) -> None:
    _commit(repo, "latest")

    output = tmp_path / "output"
    result = _run(
        "newsletter-range.sh",
        cwd=repo,
        GITHUB_OUTPUT=str(output),
        INPUT_COMMIT=override,
    )

    assert result.returncode == 1
    assert "::error::No commit to start from" in result.stdout
    assert not output.exists()


def _gather(repo: Path, out_dir: Path, start: str) -> dict[str, str]:
    output = out_dir / "output"
    result = _run(
        "gather-newsletter-commits.sh",
        str(out_dir),
        cwd=repo,
        GITHUB_OUTPUT=str(output),
        START_COMMIT=start,
        END_COMMIT="HEAD",
    )
    assert result.returncode == 0, result.stderr
    return _outputs(output)


def _subjects(path: Path) -> list[str]:
    return [
        line.split(" ", 2)[2]
        for line in path.read_text(encoding="utf-8").splitlines()
    ]


def test_gather_keeps_every_author_but_the_bots(
    repo: Path, tmp_path: Path
) -> None:
    start = _commit(repo, "base")
    _commit(repo, "feat: a", author="Alex Turner")
    _commit(repo, "Add b", author="alexander-turner")
    _commit(
        repo, "fix(x): c", author="Claude", file="website_content/article.md"
    )
    _commit(repo, "Address review")
    _commit(repo, "bump", author="dependabot[bot]")
    _commit(repo, "fix: format", author="github-actions[bot]")

    assert _gather(repo, tmp_path, start) == {"commit_count": "4"}
    assert _subjects(tmp_path / "commits.txt") == [
        "Address review",
        "fix(x): c",
        "Add b",
        "feat: a",
    ]
    assert _subjects(tmp_path / "features.txt") == ["Add b", "feat: a"]
    assert _subjects(tmp_path / "fixes.txt") == ["fix(x): c"]
    assert (tmp_path / "content_files.txt").read_text(
        encoding="utf-8"
    ) == "website_content/article.md\n"


def test_gather_skips_when_only_bots_committed(
    repo: Path, tmp_path: Path
) -> None:
    start = _commit(repo, "base")
    _commit(repo, "bump", author="dependabot[bot]")

    assert _gather(repo, tmp_path, start) == {
        "commit_count": "0",
        "skip": "true",
    }


def test_gather_fails_on_a_bad_range(repo: Path, tmp_path: Path) -> None:
    _commit(repo, "base")
    result = _run(
        "gather-newsletter-commits.sh",
        str(tmp_path),
        cwd=repo,
        GITHUB_OUTPUT=str(tmp_path / "output"),
        START_COMMIT="deadbeef",
        END_COMMIT="HEAD",
    )
    assert result.returncode != 0


def _ask(
    tmp_path: Path,
    reply_body: dict[str, object],
    *,
    model: str = "some-model",
    models: tuple[dict[str, str], ...] = (),
) -> subprocess.CompletedProcess[str]:
    reply = tmp_path / "reply.json"
    reply.write_text(json.dumps(reply_body), encoding="utf-8")
    listing = tmp_path / "models.json"
    listing.write_text(json.dumps({"data": models}), encoding="utf-8")
    prompt = tmp_path / "prompt.md"
    prompt.write_text("Hi", encoding="utf-8")
    stub_dir = tmp_path / "bin"
    stub_dir.mkdir()
    curl = stub_dir / "curl"
    curl.write_text(
        "#!/usr/bin/env bash\n"
        'while [ "$1" != "-o" ]; do shift; done\n'
        'case "$*" in\n'
        f'*/v1/models*) cp "{listing}" "$2" ;;\n'
        f'*) cp "{reply}" "$2"; payload="${{@: -1}}"; cp "${{payload#@}}" "{tmp_path}/sent.json" ;;\n'
        "esac\n"
        "printf 200\n",
        encoding="utf-8",
    )
    curl.chmod(0o755)

    return _run(
        "ask-claude.sh",
        model,
        str(prompt),
        cwd=tmp_path,
        PATH=f"{stub_dir}:{os.environ['PATH']}",
        ANTHROPIC_API_KEY="dummy",
    )


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        ([{"type": "text", "text": "Draft"}], "Draft\n"),
        (
            [
                {"type": "thinking", "thinking": ""},
                {"type": "text", "text": "Draft"},
            ],
            "Draft\n",
        ),
        ([{"type": "thinking", "thinking": ""}], None),
        ([], None),
    ],
)
def test_ask_claude_prints_only_the_reply_text(
    tmp_path: Path, content: list[dict[str, str]], expected: str | None
) -> None:
    result = _ask(tmp_path, {"stop_reason": "end_turn", "content": content})

    if expected is None:
        assert result.returncode == 1
        assert "returned no content" in result.stderr
    else:
        assert (result.returncode, result.stdout) == (0, expected)


def test_ask_claude_rejects_a_truncated_reply(tmp_path: Path) -> None:
    result = _ask(
        tmp_path,
        {
            "stop_reason": "max_tokens",
            "content": [{"type": "text", "text": "Half a dra"}],
        },
    )
    assert (result.returncode, result.stdout) == (1, "")
    assert "cut off" in result.stderr


_REPLY = {
    "stop_reason": "end_turn",
    "content": [{"type": "text", "text": "Hi"}],
}


def _model(model_id: str, line: str, released: str) -> dict[str, str]:
    return {
        "id": model_id,
        "line": line,
        "created_at": f"{released}T00:00:00Z",
    }


@pytest.mark.parametrize(
    ("model", "expected"),
    [
        ("claude-sonnet-latest", "sonnet-new"),
        ("claude-opus-latest", "opus-newest"),
        ("claude-sonnet-5-6", "claude-sonnet-5-6"),
    ],
)
def test_ask_claude_resolves_the_latest_model(
    tmp_path: Path, model: str, expected: str
) -> None:
    models = (
        _model("sonnet-old", "sonnet", "2026-01-01"),
        _model("opus-newest", "opus", "2026-12-01"),
        _model("sonnet-new", "sonnet", "2026-06-01"),
    )
    result = _ask(tmp_path, _REPLY, model=model, models=models)

    assert (result.returncode, result.stdout) == (0, "Hi\n"), result.stderr
    sent = json.loads((tmp_path / "sent.json").read_text(encoding="utf-8"))
    assert sent["model"] == expected


def test_ask_claude_fails_when_no_model_matches(tmp_path: Path) -> None:
    models = (_model("opus-newest", "opus", "2026-12-01"),)
    result = _ask(tmp_path, _REPLY, model="claude-sonnet-latest", models=models)

    assert (result.returncode, result.stdout) == (1, "")
    assert "no active sonnet model" in result.stderr
    assert not (tmp_path / "sent.json").exists()
