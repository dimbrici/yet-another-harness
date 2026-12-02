"""Toolchain smoke tests baked into the verifier image at /opt/p1-checks/tests.

These are not the grading suite. They prove that the verifier carries the check
toolchain and a runnable test tree, so that the graded suite can be added on the
same path without touching the image layout. Grading logic is out of scope here.
"""

import pathlib
import sys

P1_CHECKS = pathlib.Path("/opt/p1-checks")
WORKSPACE = pathlib.Path("/workspace")


def test_check_tree_is_installed():
    assert (P1_CHECKS / "tests").is_dir()
    assert pathlib.Path(__file__).resolve().parent == (P1_CHECKS / "tests").resolve()


def test_workspace_mount_point_exists():
    assert WORKSPACE.is_dir()


def test_python_toolchain_runs():
    assert sys.version_info >= (3, 9)
    assert sys.executable


def test_scratch_space_is_writable(tmp_path):
    target = tmp_path / "scratch.txt"
    target.write_text("ok", encoding="utf-8")
    assert target.read_text(encoding="utf-8") == "ok"
