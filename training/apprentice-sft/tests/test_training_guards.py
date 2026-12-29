import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from train_qwen35_2b_qlora import (
    assistant_training_template,
    load_rows,
    select_language_lora_targets,
)


class TemplateTests(unittest.TestCase):
    def test_generation_span_wraps_only_assistant_branch(self):
        template = (
            '{%- if message.role == "user" %}USER'
            '{%- elif message.role == "assistant" %}ASSISTANT'
            '{%- elif message.role == "tool" %}TOOL'
        )
        patched = assistant_training_template(template)
        self.assertEqual(patched.count("{% generation %}"), 1)
        self.assertEqual(patched.count("{% endgeneration %}"), 1)
        self.assertIn('{%- elif message.role == "assistant" %}\n{% generation %}', patched)
        self.assertIn('{% endgeneration %}\n{%- elif message.role == "tool" %}', patched)

    def test_unexpected_template_fails_closed(self):
        with self.assertRaises(ValueError):
            assistant_training_template('no recognized branches')

    def test_only_language_decoder_projection_targets_selected(self):
        names = [
            "model.language_model.layers.0.self_attn.q_proj",
            "model.visual.blocks.0.attn.q_proj",
            "model.language_model.layers.1.mlp.down_proj",
            "model.language_model.norm",
        ]
        self.assertEqual(
            select_language_lora_targets(names),
            [
                "model.language_model.layers.0.self_attn.q_proj",
                "model.language_model.layers.1.mlp.down_proj",
            ],
        )

    def test_missing_language_targets_fails_closed(self):
        with self.assertRaises(ValueError):
            select_language_lora_targets(["model.visual.blocks.0.attn.q_proj"])

    def test_load_rows_masks_user_tokens_and_rejects_long_rows(self):
        class FakeTokenizer:
            def apply_chat_template(self, *args, **kwargs):
                return {"input_ids": [11, 12, 13, 14], "assistant_masks": [0, 0, 1, 1]}

        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "train.jsonl"
            path.write_text(
                '{"messages":[{"role":"user","content":"q"},{"role":"assistant","content":"a"}]}\n',
                encoding="utf-8",
            )
            rows = load_rows(path, FakeTokenizer(), 4, "template")
            self.assertEqual(rows[0]["labels"], [-100, -100, 13, 14])
            with self.assertRaisesRegex(ValueError, "exceed max_length"):
                load_rows(path, FakeTokenizer(), 3, "template")


if __name__ == "__main__":
    unittest.main()
