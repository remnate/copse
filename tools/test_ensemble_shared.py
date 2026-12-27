"""Check shared writers without staging existing work or changing the Git index."""
import unittest

import test_ensemble_guard as guard


class SharedTests(unittest.TestCase):
    setUp = guard.HandoffTests.setUp
    save = guard.HandoffTests.save
    git = guard.HandoffTests.git
    guard = guard.HandoffTests.guard

    def begin(self):
        self.parts = [
            {"owner": "Reader", "role": "read-only", "files": ["notes"]},
            {"owner": "Writer", "role": "writing", "files": ["a", "b"]},
        ]
        self.save()
        self.guard("plan", self.plan)
        return self.guard("shared-start", self.plan)

    def test_dirty_checkout_keeps_staged_and_unstaged_work(self):
        self.file.write_text("staged input")
        self.git("add", "a")
        self.file.write_text("staged input and unsaved edits")
        note = self.work / "notes"
        note.write_text("user draft")
        initial = self.git("write-tree")
        baseline = self.begin()
        self.assertEqual(len(baseline), 64)
        self.file.write_text(self.file.read_text() + " plus writer edit")
        (self.work / "b").write_text("new result")
        self.assertEqual(self.guard("shared-check", self.plan, baseline), self.guard("snapshot"))
        self.assertEqual(self.git("write-tree"), initial)
        self.assertEqual(self.git("show", ":a"), "staged input")
        self.assertEqual(note.read_text(), "user draft")
        self.file.write_text(self.file.read_text() + " plus fix")
        self.assertEqual(self.guard("shared-check", self.plan, baseline), self.guard("snapshot"))
        self.guard("integrate", self.plan, ok=False)

    def test_outside_assignment_or_index_changed(self):
        baseline = self.begin()
        note = self.work / "notes"
        note.write_text("read-only file")
        self.guard("shared-check", self.plan, baseline, ok=False)
        self.assertEqual(note.read_text(), "read-only file")
        note.unlink()
        self.file.write_text("writer edit")
        self.git("add", "a")
        self.guard("shared-check", self.plan, baseline, ok=False)
        self.assertEqual(self.git("show", ":a"), "writer edit")

    def test_changed_plan_and_mixed_delivery_rejected(self):
        baseline = self.begin()
        self.parts[1]["files"].append("notes")
        self.save()
        self.guard("shared-check", self.plan, baseline, ok=False)
        self.parts[1]["commit"] = self.base
        self.save()
        self.guard("shared-start", self.plan, ok=False)
        self.parts = self.parts[:1]
        self.save()
        self.guard("shared-start", self.plan, ok=False)
