#!/usr/bin/env python3
"""
Classify Playwright blob-report failures as snapshot-only or real.

A "snapshot failure" is a failed test whose attachments include at least
one ``*-actual.png`` — produced by ``toHaveScreenshot()`` for both
missing and pixel-diff outcomes. Other failed tests (timeouts, page
errors, exceptions before reaching ``toHaveScreenshot()``) are "real".

A "flaky failure" is a test that only reached its expected status after
one or more retries. Zero-flakiness policy: nondeterminism is a defect,
so flaky tests count as real failures and fail the shard — with one
carve-out. A retry whose failed attempts were all snapshot comparisons
(status ``failed`` with an ``*-actual.png``) is snapshot churn: the
capture reaches the diff gallery like any deterministic diff, and the
baseline decision belongs to the reviewer. Any timeout, crash, or
pre-assertion error on a retried attempt still fails the shard.

Reads one or more blob-report ZIPs and writes flags suitable for
``$GITHUB_OUTPUT``:

- ``has_any_failures`` — at least one test ended unexpected or flaky
- ``has_real_failures`` — at least one real or flaky failure

Snapshot-only shards stay green while the overall ``visual-testing``
status and ``publish-visual-report`` still surface a failure.
"""

from __future__ import annotations

import argparse
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

sys.path.append(str(Path(__file__).parent.parent))

# pylint: disable=wrong-import-position
# skipcq: FLK-E402
from scripts.blob_report import iter_events  # noqa: E402

_ACTUAL_SUFFIX = "-actual.png"


_FailureKind = Literal["snapshot", "real", "flaky"]


@dataclass
class _TestState:
    """Everything the blob report says about one test across its retries."""

    expected_status: str = "passed"
    observed_statuses: list[str] = field(default_factory=list)
    has_snapshot_attachment: bool = False


@dataclass(frozen=True)
class Classification:
    """Aggregate counts across every blob report inspected."""

    snapshot_failures: int
    real_failures: int
    flaky_failures: int = 0

    @property
    def has_any_failures(self) -> bool:
        """True iff any snapshot, real, or flaky failure was observed."""
        return (
            self.snapshot_failures > 0
            or self.real_failures > 0
            or self.flaky_failures > 0
        )

    @property
    def has_real_failures(self) -> bool:
        """True iff at least one non-snapshot or flaky failure was observed."""
        return self.real_failures > 0 or self.flaky_failures > 0


def _record_test_end(tests: dict[str, _TestState], params: dict) -> None:
    """Record one attempt's outcome from an ``onTestEnd`` event."""
    test = params.get("test") or {}
    result = params.get("result") or {}
    test_id = test.get("testId")
    if not test_id:
        return
    state = tests[test_id]
    expected = test.get("expectedStatus")
    if expected:
        state.expected_status = expected
    status = result.get("status")
    if status:
        state.observed_statuses.append(status)


def _record_attachments(tests: dict[str, _TestState], params: dict) -> None:
    """Note a screenshot-diff attachment from an ``onAttach`` event."""
    test_id = params.get("testId")
    if not test_id:
        return
    for attachment in params.get("attachments") or []:
        name = attachment.get("name") or ""
        if name.endswith(_ACTUAL_SUFFIX):
            tests[test_id].has_snapshot_attachment = True
            return


def _collect_test_states(blob_zip: Path) -> dict[str, _TestState]:
    """Replay one blob ZIP's events into per-test state."""
    tests: dict[str, _TestState] = defaultdict(_TestState)
    for event in iter_events(blob_zip):
        method = event.get("method")
        params = event.get("params") or {}
        if method == "onTestEnd":
            _record_test_end(tests, params)
        elif method == "onAttach":
            _record_attachments(tests, params)
    return tests


def _failure_kind(state: _TestState) -> _FailureKind | None:
    """Classify one test's attempts, or None if it passed cleanly or never
    ran."""
    unexpected_statuses = [
        status
        for status in state.observed_statuses
        if status != state.expected_status
    ]
    if not unexpected_statuses:
        return None
    if state.expected_status not in state.observed_statuses:
        return "snapshot" if state.has_snapshot_attachment else "real"
    # The test reached its expected status only after a retry. When every
    # failed attempt was a snapshot comparison, the retry is snapshot churn
    # bound for the diff gallery; otherwise the nondeterminism is a defect
    # that blocks the shard like a real failure.
    if state.has_snapshot_attachment and all(
        status == "failed" for status in unexpected_statuses
    ):
        return "snapshot"
    return "flaky"


def classify_directory(blob_reports_dir: Path) -> Classification:
    """Classify every ``*.zip`` blob report under ``blob_reports_dir``."""
    counts: Counter[_FailureKind | None] = Counter(
        _failure_kind(state)
        for blob_zip in sorted(blob_reports_dir.rglob("*.zip"))
        for state in _collect_test_states(blob_zip).values()
    )
    return Classification(
        snapshot_failures=counts["snapshot"],
        real_failures=counts["real"],
        flaky_failures=counts["flaky"],
    )


def _write_flags(result: Classification, output_path: Path | None) -> None:
    """Write ``key=value`` flags to ``output_path``, or stdout if None."""
    lines = [
        f"has_any_failures={'true' if result.has_any_failures else 'false'}",
        f"has_real_failures={'true' if result.has_real_failures else 'false'}",
        f"snapshot_failures={result.snapshot_failures}",
        f"real_failures={result.real_failures}",
        f"flaky_failures={result.flaky_failures}",
    ]
    text = "\n".join(lines) + "\n"
    if output_path is None:
        sys.stdout.write(text)
    else:
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(text, encoding="utf-8")


def _parse_args(argv: list[str] | None) -> argparse.Namespace:
    """Parse the command-line arguments."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "blob_reports_dir",
        type=Path,
        help="Directory containing Playwright blob-report ZIPs. May be "
        "missing when --playwright-outcome is supplied (treated as a crash "
        "before report write).",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Write flags here instead of stdout (e.g. $GITHUB_OUTPUT or a "
        "status artifact file).",
    )
    parser.add_argument(
        "--fail-on-real",
        action="store_true",
        help="Exit non-zero when real (non-snapshot) failures exist. "
        "Snapshot-only outcomes always exit 0.",
    )
    parser.add_argument(
        "--playwright-outcome",
        default=None,
        help="Outcome of the Playwright step (success|failure|cancelled|"
        "skipped). When set, a missing/empty blob directory is tolerated; "
        "a 'failure' outcome with no recorded failures is surfaced as a "
        "real failure (crash before the report was written).",
    )
    return parser.parse_args(argv)


def _classify(
    blob_reports_dir: Path, playwright_outcome: str | None
) -> Classification:
    """
    Classify the blob reports, accounting for the Playwright step's outcome.

    A failed step that recorded no failures crashed before writing its report,
    so it counts as one real failure.
    """
    if blob_reports_dir.is_dir():
        result = classify_directory(blob_reports_dir)
    elif playwright_outcome is not None:
        result = Classification(snapshot_failures=0, real_failures=0)
    else:
        raise NotADirectoryError(blob_reports_dir)

    if playwright_outcome == "failure" and not result.has_any_failures:
        return Classification(snapshot_failures=0, real_failures=1)
    return result


def main(argv: list[str] | None = None) -> int:
    """
    CLI entry point.

    Returns ``1`` iff ``--fail-on-real`` is set and real (non-snapshot)
    failures exist.
    """
    args = _parse_args(argv)
    result = _classify(args.blob_reports_dir, args.playwright_outcome)
    _write_flags(result, args.output)
    return 1 if args.fail_on_real and result.has_real_failures else 0


if __name__ == "__main__":
    sys.exit(main())
