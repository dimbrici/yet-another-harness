import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest

HAS_YAML = importlib.util.find_spec("yaml") is not None
HELPERS_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
REPO_ROOT = os.path.dirname(os.path.dirname(HELPERS_DIR))
SCRIPT = os.path.join(HELPERS_DIR, "routing_lookup.py")
REAL_MODELS = os.path.join(REPO_ROOT, "framework", "roles", "models.yaml")


def run_cli(*args):
    return subprocess.run(
        [sys.executable, SCRIPT, *args],
        capture_output=True,
        text=True,
        check=False,
    )


@unittest.skipUnless(HAS_YAML, "PyYAML is required for routing_lookup.py")
class RoutingLookupCli(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.yaml_path = os.path.join(self.tmp.name, "models.yaml")

    def tearDown(self):
        self.tmp.cleanup()

    def write_yaml(self, text):
        with open(self.yaml_path, "w", encoding="utf-8") as fh:
            fh.write(text)

    def test_resolves_provider_model_and_optional_thinking(self):
        self.write_yaml(
            "planning:\n"
            "  provider: acme\n"
            "  model: m-plan\n"
            "  thinking: high\n"
            "research:\n"
            "  provider: acme\n"
            "  model: m-res\n"
        )
        res = run_cli(self.yaml_path, "planning")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(res.stdout.strip(), "acme m-plan high")

        res2 = run_cli(self.yaml_path, "research")
        self.assertEqual(res2.returncode, 0, res2.stderr)
        self.assertEqual(res2.stdout.strip(), "acme m-res")

    def test_fails_closed_on_unknown_role_or_invalid_thinking(self):
        self.write_yaml(
            "planning:\n"
            "  provider: acme\n"
            "  model: m-plan\n"
            "  thinking: turbo\n"
        )
        self.assertEqual(run_cli(self.yaml_path, "unknown").returncode, 2)
        bad = run_cli(self.yaml_path, "planning")
        self.assertEqual(bad.returncode, 2)
        self.assertIn("turbo", bad.stderr)

    def test_real_models_yaml_lists_all_seven_routed_roles(self):
        res = run_cli(REAL_MODELS, "--roles")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(
            res.stdout.splitlines(),
            ["architect", "deliberation", "implementation", "interlocutor", "planning", "research", "reviewer"],
        )


if __name__ == "__main__":
    unittest.main()
