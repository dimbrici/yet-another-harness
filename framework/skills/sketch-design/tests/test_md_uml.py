"""Unit tests for md_uml's reference parsing (no uml-viewer needed)."""

import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import md_uml  # noqa: E402


class RoleRefs(unittest.TestCase):
    def test_single_role_card(self):
        self.assertEqual(md_uml.role_refs("defined once in the `reviewer` role card."), {"reviewer"})

    def test_two_role_cards(self):
        text = "the `implementation` and `reviewer` role cards define it"
        self.assertEqual(md_uml.role_refs(text), {"implementation", "reviewer"})

    def test_list_of_role_cards(self):
        text = "the `implementation`, `reviewer` and `planning` role cards"
        self.assertEqual(md_uml.role_refs(text), {"implementation", "reviewer", "planning"})

    def test_bare_role_id_is_not_a_card_reference(self):
        self.assertEqual(md_uml.role_refs("Roles are named by id (`orchestrator`, `reviewer`)."), set())


class RoleIds(unittest.TestCase):
    def test_card_declares_its_routing_id(self):
        text = "# Executor Agent\n\nThe Executor is the role named `implementation` in the routing file."
        self.assertEqual(md_uml.role_ids("executor", text), {"executor", "implementation"})

    def test_front_matter_role(self):
        text = "---\nrole: reviewer\n---\n# Reviewer\n"
        self.assertEqual(md_uml.role_ids("reviewer", text), {"reviewer"})


if __name__ == "__main__":
    unittest.main()
