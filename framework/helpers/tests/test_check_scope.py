import json
import os
import subprocess
import sys
import tempfile
import unittest

HELPERS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(os.path.dirname(HELPERS_DIR))
SCRIPT = os.path.join(HELPERS_DIR, "check_scope.py")

POLICY = {
    "title": "test policy",
    "prefix": "",
    "order": ["portable", "harness", "roles", "helpers"],
    "levels": [["portable"], ["harness"], ["roles"], ["helpers"]],
    "foreign": [],
    "omit": [],
    "exclude": [],
    "proposals": [],
}


def write(path, content):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as fh:
        fh.write(content)


def run_check(root, policy_path):
    return subprocess.run(
        [sys.executable, SCRIPT, "--root", root, "--policy", policy_path],
        capture_output=True,
        text=True,
        check=False,
    )


class CheckScopeCli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.fw = os.path.join(self.tmp.name, "framework")
        self.policy = os.path.join(self.tmp.name, "policy.json")
        write(self.policy, json.dumps(POLICY))
        write(
            os.path.join(self.fw, "skills", "core", "SKILL.md"),
            "---\nname: core\nmetadata:\n  scope: portable\n---\n# Core\n",
        )
        write(
            os.path.join(self.fw, "skills", "rules", "SKILL.md"),
            "---\nname: rules\nmetadata:\n  scope: harness\n---\n# Rules\nUses `core`.\n",
        )
        write(
            os.path.join(self.fw, "roles", "worker.md"),
            "---\nrole: worker\nskills:\n  - rules\n  - core\n---\n# Worker\n",
        )
        write(
            os.path.join(self.fw, "helpers", "launch.sh"),
            "#!/usr/bin/env bash\n# reads worker.md\n",
        )

    def tearDown(self):
        self.tmp.cleanup()

    def test_passes_on_clean_inward_graph(self):
        res = run_check(self.fw, self.policy)
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertIn("0 violations, 0 cycles", res.stdout)

    def test_fails_on_outward_ring_violation(self):
        write(
            os.path.join(self.fw, "skills", "rules", "SKILL.md"),
            "---\nname: rules\nmetadata:\n  scope: harness\n---\n# Rules\nSee `worker` role card.\n",
        )
        res = run_check(self.fw, self.policy)
        self.assertEqual(res.returncode, 1)
        self.assertIn("harness.rules -> roles.worker", res.stderr)

    def test_fails_on_two_way_cycle(self):
        write(os.path.join(self.fw, "helpers", "alpha.sh"), "#!/usr/bin/env bash\n# calls beta.sh\n")
        write(os.path.join(self.fw, "helpers", "beta.sh"), "#!/usr/bin/env bash\n# calls alpha.sh\n")
        res = run_check(self.fw, self.policy)
        self.assertEqual(res.returncode, 1)
        self.assertIn("cycle", res.stderr.lower())
        self.assertIn("helpers.alpha", res.stderr)
        self.assertIn("helpers.beta", res.stderr)

    def test_fails_on_three_node_cycle(self):
        write(os.path.join(self.fw, "helpers", "a.sh"), "#!/usr/bin/env bash\n# calls b.sh\n")
        write(os.path.join(self.fw, "helpers", "b.sh"), "#!/usr/bin/env bash\n# calls c.sh\n")
        write(os.path.join(self.fw, "helpers", "c.sh"), "#!/usr/bin/env bash\n# calls a.sh\n")
        res = run_check(self.fw, self.policy)
        self.assertEqual(res.returncode, 1)
        self.assertIn("cycle", res.stderr.lower())

    def test_fails_on_unassigned_ring(self):
        write(
            os.path.join(self.fw, "mystery", "thing.md"),
            "# Mystery\n",
        )
        res = run_check(self.fw, self.policy)
        self.assertEqual(res.returncode, 1)
        self.assertIn("mystery.thing", res.stderr)

    def test_passes_on_real_repository_framework(self):
        res = run_check(
            os.path.join(REPO_ROOT, "framework"),
            os.path.join(REPO_ROOT, ".uml", "policy.json"),
        )
        self.assertEqual(res.returncode, 0, res.stderr + res.stdout)
        self.assertIn("0 violations, 0 cycles", res.stdout)


if __name__ == "__main__":
    unittest.main()
