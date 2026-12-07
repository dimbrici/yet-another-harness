"""Behaviour tests for tests/grade.py: the reward comes from the test report, never from pytest's exit code.

Run: uvx --python 3.12 pytest -q task-template/grader-tests
"""

import json
import os
import subprocess
import sys
from pathlib import Path

# GRADE_PY lets mutation testing point at a copy (mutator skips files under tests/).
GRADE = Path(os.environ.get("GRADE_PY", Path(__file__).resolve().parent.parent / "tests" / "grade.py"))


def run_grade(tmp_path: Path, report: dict | str | None, expected: int) -> tuple[int, str | None]:
    report_path = tmp_path / "ctrf.json"
    if isinstance(report, dict):
        report_path.write_text(json.dumps(report))
    elif isinstance(report, str):
        report_path.write_text(report)
    reward_path = tmp_path / "reward.txt"
    proc = subprocess.run(
        [sys.executable, str(GRADE), str(report_path), str(expected), str(reward_path)],
        capture_output=True,
        check=False,
        text=True,
    )
    reward = reward_path.read_text().strip() if reward_path.exists() else None
    return proc.returncode, reward


def ctrf(tests: int, passed: int, failed: int, skipped: int = 0) -> dict:
    summary = {"tests": tests, "passed": passed, "failed": failed, "skipped": skipped, "pending": 0, "other": 0}
    return {"results": {"tool": {"name": "pytest"}, "summary": summary, "tests": []}}


def test_all_expected_tests_passed_gives_reward_1(tmp_path):
    assert run_grade(tmp_path, ctrf(tests=2, passed=2, failed=0), expected=2) == (0, "1")


def test_a_failing_test_gives_reward_0(tmp_path):
    assert run_grade(tmp_path, ctrf(tests=2, passed=1, failed=1), expected=2) == (0, "0")


def test_no_report_writes_no_reward(tmp_path):
    # e.g. agent code called os._exit(0) on import, so pytest never wrote its report
    code, reward = run_grade(tmp_path, None, expected=2)
    assert code != 0 and reward is None


def test_fewer_tests_than_expected_writes_no_reward(tmp_path):
    # e.g. tests were deselected or never collected
    code, reward = run_grade(tmp_path, ctrf(tests=1, passed=1, failed=0), expected=2)
    assert code != 0 and reward is None


def test_skipped_tests_do_not_count_as_passed(tmp_path):
    assert run_grade(tmp_path, ctrf(tests=2, passed=1, failed=0, skipped=1), expected=2) == (0, "0")


def test_unreadable_report_writes_no_reward(tmp_path):
    code, reward = run_grade(tmp_path, "{not json", expected=2)
    assert code != 0 and reward is None
