import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

MODULE_PATH = Path(__file__).resolve().parents[1] / "academy.py"
SPEC = importlib.util.spec_from_file_location("academy", MODULE_PATH)
academy = importlib.util.module_from_spec(SPEC)
assert SPEC.loader is not None
SPEC.loader.exec_module(academy)


class AcademyTests(unittest.TestCase):
    def setUp(self):
        self.curriculum = academy.load_curriculum()
        self.state = {"schema_version": 1, "completed": {}, "attempts": [], "updated_at": None}

    def test_first_task_is_discrete_math(self):
        task = academy.next_module(self.curriculum, self.state)
        self.assertEqual(task["id"], "math-discrete")

    def test_prerequisite_blocks_downstream_module(self):
        module = next(m for m in self.curriculum["modules"] if m["id"] == "logic-formal")
        self.assertEqual(module["prerequisites"], ["math-discrete"])
        self.assertNotIn("logic-formal", [academy.next_module(self.curriculum, self.state)["id"]])

    def test_verified_prerequisite_unlocks_next_task(self):
        self.state["completed"]["math-discrete"] = {"status": "verified"}
        self.assertEqual(academy.next_module(self.curriculum, self.state)["id"], "logic-formal")

    def test_task_prompt_contains_deliverable_and_checks(self):
        module = self.curriculum["modules"][0]
        prompt = academy.task_prompt(module)
        self.assertIn(module["deliverable"], prompt)
        for check in module["checks"]:
            self.assertIn(check, prompt)

    def test_verified_record_requires_evidence_and_prerequisites(self):
        with tempfile.TemporaryDirectory() as tmp:
            state_path = Path(tmp) / "progress.json"
            evidence = Path(tmp) / "report.json"
            evidence.write_text(json.dumps({"result": "passed"}), encoding="utf-8")
            args = type("Args", (), {
                "state": state_path, "module": "logic-formal", "status": "verified",
                "evidence": str(evidence), "notes": ""
            })()
            self.assertEqual(academy.cmd_record(args), 2)
            args.module = "math-discrete"
            self.assertEqual(academy.cmd_record(args), 0)
            saved = json.loads(state_path.read_text(encoding="utf-8"))
            self.assertEqual(saved["completed"]["math-discrete"]["status"], "verified")
            self.assertEqual(len(saved["completed"]["math-discrete"]["evidence_sha256"]), 64)


if __name__ == "__main__":
    unittest.main()
