import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from train_qwen35_2b_qlora import load_rows


class AssistantMaskTests(unittest.TestCase):
    class Tokenizer:
        def __init__(self, ids, masks):
            self.ids = ids
            self.masks = masks

        def apply_chat_template(self, messages, **kwargs):
            self.kwargs = kwargs
            result = {"input_ids": self.ids}
            if self.masks is not None:
                result["assistant_masks"] = self.masks
            return result

    def load(self, tokenizer, max_length=16):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "rows.jsonl"
            path.write_text(
                '{"messages":[{"role":"user","content":"question"},'
                '{"role":"assistant","content":"answer"}]}\n',
                encoding="utf-8",
            )
            return load_rows(path, tokenizer, max_length)

    def test_masks_user_tokens_and_keeps_assistant_tokens(self):
        tokenizer = self.Tokenizer([10, 11, 12, 13], [0, 0, 1, 1])
        row = self.load(tokenizer)[0]
        self.assertEqual(row["labels"], [-100, -100, 12, 13])
        self.assertTrue(tokenizer.kwargs["return_assistant_tokens_mask"])

    def test_rejects_missing_assistant_mask(self):
        tokenizer = self.Tokenizer([10, 11], None)
        with self.assertRaisesRegex(ValueError, "assistant_masks"):
            self.load(tokenizer)

    def test_rejects_overlength_instead_of_truncating(self):
        tokenizer = self.Tokenizer(list(range(20)), [0] * 10 + [1] * 10)
        with self.assertRaisesRegex(ValueError, "refusing truncation"):
            self.load(tokenizer, max_length=16)

    def test_rejects_empty_assistant_loss_mask(self):
        tokenizer = self.Tokenizer([10, 11], [0, 0])
        with self.assertRaisesRegex(ValueError, "no assistant tokens"):
            self.load(tokenizer)


if __name__ == "__main__":
    unittest.main()
