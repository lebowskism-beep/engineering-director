import hashlib
import json
import tempfile
import unittest
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from build_sft_dataset import build

def example(eid="e1", group="g1"):
    return {
        "schema_version": 1, "example_id": eid, "group_id": group,
        "target_model_id": "apprentice-designated", "base_model_id": "org/model",
        "base_model_revision": "immutable-sha", "status": "approved",
        "author_id": "learner", "reviewer_id": "independent",
        "verified_at": "2026-12-29T12:00:00Z",
        "rights": {"status": "cleared", "consent": "not_required", "basis": "original work"},
        "source_artifact": {"ref": "academy://report", "revision": "r1", "sha256": "a" * 64},
        "evidence": [{"ref": "ci://run/1", "sha256": "b" * 64, "kind": "test_backed"}],
        "messages": [{"role": "user", "content": "Explain the invariant."},
                     {"role": "assistant", "content": "Each transition preserves the invariant."}],
    }

class DatasetBuilderTests(unittest.TestCase):
    def run_build(self, records):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        source = root / "in.jsonl"
        source.write_text("".join(json.dumps(x) + "\n" for x in records), encoding="utf-8")
        manifest = build(source, root / "out", target_model_id="apprentice-designated",
                         base_model_id="org/model", base_model_revision="immutable-sha", seed="stable")
        return root / "out", manifest

    def test_accepts_and_hashes_outputs(self):
        out, manifest = self.run_build([example()])
        self.assertEqual(manifest["accepted"], 1)
        self.assertEqual(manifest["training_status"], "dataset_only_no_weights_changed")
        for filename, expected in manifest["outputs"].items():
            self.assertEqual(hashlib.sha256((out / filename).read_bytes()).hexdigest(), expected)

    def test_rejects_self_review(self):
        item = example()
        item["reviewer_id"] = item["author_id"]
        _, result = self.run_build([item])
        self.assertEqual(result["rejected"]["not_independent_review"], 1)

    def test_rejects_wrong_model_revision(self):
        item = example()
        item["base_model_revision"] = "main"
        _, result = self.run_build([item])
        self.assertEqual(result["rejected"]["wrong_base_revision"], 1)

    def test_rejects_uncleared_rights(self):
        item = example()
        item["rights"]["status"] = "unknown"
        _, result = self.run_build([item])
        self.assertEqual(result["rejected"]["rights_not_cleared"], 1)

    def test_rejects_secret_and_pii(self):
        secret, pii = example("secret"), example("pii")
        secret["messages"][1]["content"] = "key sk-abcdefghijklmnopqrstuvwxyz123456"
        pii["messages"][1]["content"] = "Email user@example.com"
        _, result = self.run_build([secret, pii])
        self.assertEqual(result["rejected"]["secret_pattern"], 1)
        self.assertEqual(result["rejected"]["possible_personal_data"], 1)

    def test_rejects_duplicate_content(self):
        _, result = self.run_build([example("a"), example("b")])
        self.assertEqual(result["accepted"], 1)
        self.assertEqual(result["rejected"]["duplicate_content"], 1)

    def test_rejects_bad_dialogue(self):
        item = example()
        item["messages"].append({"role": "assistant", "content": "second consecutive assistant"})
        _, result = self.run_build([item])
        self.assertEqual(result["rejected"]["non_alternating_dialogue"], 1)

    def test_manifest_keeps_provenance_not_chat_content(self):
        _, result = self.run_build([example()])
        rendered = json.dumps(result)
        self.assertIn("ci://run/1", rendered)
        self.assertNotIn("Explain the invariant", rendered)

if __name__ == "__main__":
    unittest.main()
