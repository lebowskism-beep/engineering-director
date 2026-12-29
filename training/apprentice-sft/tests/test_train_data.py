import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from train_qwen35_2b_qlora import assistant_training_template, load_rows, select_language_lora_targets


class AssistantMaskTests(unittest.TestCase):
    TEMPLATE = '{%- elif message.role == "assistant" %}assistant output{%- elif message.role == "tool" %}tool output'

    class Tokenizer:
        def __init__(self, ids, masks):
            self.ids = ids
            self.masks = masks
            self.chat_template = AssistantMaskTests.TEMPLATE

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
            template = assistant_training_template(tokenizer.chat_template)
            return load_rows(path, tokenizer, max_length, template)

    def test_lora_targets_are_confined_to_language_decoder(self):
        names = [
            "model.visual.blocks.0.attn.q_proj",
            "model.language_model.layers.0.self_attn.q_proj",
            "model.language_model.layers.0.linear_attn.in_proj_qkv",
            "model.language_model.layers.0.mlp.down_proj",
        ]
        selected = select_language_lora_targets(names)
        self.assertEqual(len(selected), 3)
        self.assertTrue(all(".language_model.layers." in name for name in selected))
        self.assertNotIn("model.visual.blocks.0.attn.q_proj", selected)

    def test_lora_target_selection_fails_closed(self):
        with self.assertRaisesRegex(ValueError, "No expected Qwen3.5"):
            select_language_lora_targets(["model.visual.blocks.0.attn.q_proj"])

    def test_template_marks_only_assistant_branch(self):
        patched = assistant_training_template(self.TEMPLATE)
        self.assertEqual(patched.count("{% generation %}"), 1)
        self.assertEqual(patched.count("{% endgeneration %}"), 1)
        self.assertLess(patched.index("{% generation %}"), patched.index("{% endgeneration %}"))

    def test_rejects_unrecognized_template(self):
        with self.assertRaisesRegex(ValueError, "Unexpected Qwen3.5"):
            assistant_training_template("unrecognized template")

    def test_masks_user_tokens_and_keeps_assistant_tokens(self):
        tokenizer = self.Tokenizer([10, 11, 12, 13], [0, 0, 1, 1])
        row = self.load(tokenizer)[0]
        self.assertEqual(row["labels"], [-100, -100, 12, 13])
        self.assertTrue(tokenizer.kwargs["return_assistant_tokens_mask"])
        self.assertIn("{% generation %}", tokenizer.kwargs["chat_template"])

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
