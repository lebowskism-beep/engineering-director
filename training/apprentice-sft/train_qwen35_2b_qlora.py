#!/usr/bin/env python3
"""QLoRA SFT experiment for Qwen3.5-2B-Base. Linux/WSL2 + CUDA required.

This produces a local PEFT adapter only. It never publishes or deploys it.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
from typing import Any

MODEL_ID = "Qwen/Qwen3.5-2B-Base"
MODEL_REVISION = "b1485b2fa6dfa1287294f269f5fb618e03d52d7c"
TARGET_MODULES = [
    "q_proj", "k_proj", "v_proj", "o_proj",
    "in_proj_qkv", "in_proj_z", "out_proj",
    "gate_proj", "up_proj", "down_proj",
]

def select_language_lora_targets(module_names: list[str]) -> list[str]:
    """Select exact text-decoder projections, excluding similarly named vision layers."""
    selected = sorted(
        name for name in module_names
        if ".language_model.layers." in name and name.rsplit(".", 1)[-1] in TARGET_MODULES
    )
    if not selected:
        raise ValueError("No expected Qwen3.5 language-model projection modules found; refusing guessed LoRA targets.")
    return selected


def assistant_training_template(template: str) -> str:
    """Mark the complete assistant turn for HF assistant-only loss masking.

    The pinned Qwen3.5 base template does not ship {% generation %} markers.
    Wrap the existing assistant branch without otherwise rewriting its format.
    """
    assistant_branch = '{%- elif message.role == "assistant" %}'
    tool_branch = '{%- elif message.role == "tool" %}'
    if template.count(assistant_branch) != 1 or template.count(tool_branch) != 1:
        raise ValueError("Unexpected Qwen3.5 chat template; refusing an unverified training-template patch.")
    patched = template.replace(assistant_branch, assistant_branch + "\n{% generation %}", 1)
    patched = patched.replace(tool_branch, "{% endgeneration %}\n" + tool_branch, 1)
    if patched.count("{% generation %}") != 1 or patched.count("{% endgeneration %}") != 1:
        raise ValueError("Failed to install exactly one assistant generation span.")
    return patched


def load_rows(path: Path, tokenizer: Any, max_length: int, chat_template: str) -> list[dict[str, list[int]]]:
    """Tokenize conversations and train only on assistant-generated tokens."""
    rows = []
    with path.open(encoding="utf-8") as handle:
        for line_number, line in enumerate(handle, 1):
            if not line.strip():
                continue
            record = json.loads(line)
            messages = record.get("messages")
            if not isinstance(messages, list) or len(messages) < 2:
                raise ValueError(f"{path}:{line_number}: invalid messages")
            if messages[-1].get("role") != "assistant":
                raise ValueError(f"{path}:{line_number}: conversation must end with assistant")
            encoded = tokenizer.apply_chat_template(
                messages, tokenize=True, add_generation_prompt=False,
                enable_thinking=False, return_dict=True,
                return_assistant_tokens_mask=True, chat_template=chat_template,
            )
            token_ids = encoded.get("input_ids")
            assistant_mask = encoded.get("assistant_masks")
            if hasattr(token_ids, "tolist"):
                token_ids = token_ids.tolist()
            if hasattr(assistant_mask, "tolist"):
                assistant_mask = assistant_mask.tolist()
            if token_ids and isinstance(token_ids[0], list):
                token_ids = token_ids[0]
            if assistant_mask and isinstance(assistant_mask[0], list):
                assistant_mask = assistant_mask[0]
            if not isinstance(token_ids, list) or not isinstance(assistant_mask, list):
                raise ValueError(f"{path}:{line_number}: template lacks assistant_masks; refusing prompt loss")
            if len(token_ids) != len(assistant_mask) or len(token_ids) < 2:
                raise ValueError(f"{path}:{line_number}: token/mask length mismatch")
            if len(token_ids) > max_length:
                raise ValueError(f"{path}:{line_number}: {len(token_ids)} tokens exceed max_length={max_length}; refusing truncation")
            labels = [token if mask else -100 for token, mask in zip(token_ids, assistant_mask)]
            if all(label == -100 for label in labels):
                raise ValueError(f"{path}:{line_number}: no assistant tokens selected for loss")
            rows.append({"input_ids": token_ids, "labels": labels})
    if not rows:
        raise ValueError(f"{path}: split is empty")
    return rows

def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--model-id", default=MODEL_ID)
    parser.add_argument("--revision", default=MODEL_REVISION)
    parser.add_argument("--max-length", type=int, default=1024)
    parser.add_argument("--max-steps", type=int, default=100)
    parser.add_argument("--eval-steps", type=int, default=25)
    args = parser.parse_args()
    if args.model_id != MODEL_ID or args.revision != MODEL_REVISION:
        raise SystemExit("This experimental recipe is pinned to the Qwen3.5-2B-Base checkpoint; refusing model substitution.")
    if not 128 <= args.max_length <= 4096 or args.max_steps < 1 or args.eval_steps < 1:
        raise SystemExit("Invalid sequence length or step limits.")
    manifest_path = args.dataset_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("base_model_id") != MODEL_ID or manifest.get("base_model_revision") != MODEL_REVISION:
        raise SystemExit("Dataset manifest base model/revision does not match this training recipe.")
    if manifest.get("training_status") != "dataset_only_no_weights_changed":
        raise SystemExit("Unexpected dataset manifest state.")
    if manifest.get("counts", {}).get("train", 0) < 2 or manifest.get("counts", {}).get("validation", 0) < 1:
        raise SystemExit("Need at least 2 training examples and 1 validation example.")

    import torch
    from transformers import AutoProcessor, Qwen3_5ForConditionalGeneration, BitsAndBytesConfig, Trainer, TrainingArguments
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training

    if not torch.cuda.is_available():
        raise SystemExit("CUDA GPU required. No CPU fallback is attempted.")
    free_bytes, total_bytes = torch.cuda.mem_get_info()
    if total_bytes < 7 * 1024**3:
        raise SystemExit("GPU has less than 7 GiB total VRAM; refusing this 2B QLoRA recipe.")
    if not torch.cuda.is_bf16_supported():
        raise SystemExit("This recipe requires GPU bfloat16 support; refusing silent precision substitution.")

    processor = AutoProcessor.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
    tokenizer = processor.tokenizer
    if tokenizer.pad_token_id is None:
        tokenizer.pad_token = tokenizer.eos_token
    tokenizer.padding_side = "right"
    training_chat_template = assistant_training_template(tokenizer.chat_template)

    quantization = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True,
        bnb_4bit_compute_dtype=torch.bfloat16,
    )
    model = Qwen3_5ForConditionalGeneration.from_pretrained(
        MODEL_ID,
        revision=MODEL_REVISION,
        quantization_config=quantization,
        torch_dtype=torch.bfloat16,
        device_map="auto",
    )
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)

    module_names = [name for name, _ in model.named_modules()]
    try:
        matched_modules = select_language_lora_targets(module_names)
    except ValueError as error:
        raise SystemExit(str(error)) from error
    print(json.dumps({"matched_language_lora_modules": matched_modules}))
    lora = LoraConfig(
        r=8,
        lora_alpha=16,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=matched_modules,
    )
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    train_rows = load_rows(args.dataset_dir / "train.jsonl", tokenizer, args.max_length, training_chat_template)
    eval_rows = load_rows(args.dataset_dir / "validation.jsonl", tokenizer, args.max_length, training_chat_template)

    import torch
    class ChatDataset(torch.utils.data.Dataset):
        def __init__(self, rows):
            self.rows = rows
        def __len__(self):
            return len(self.rows)
        def __getitem__(self, index):
            return self.rows[index]

    class Collator:
        def __call__(self, features):
            input_features = [{"input_ids": row["input_ids"]} for row in features]
            batch = tokenizer.pad(input_features, padding=True, return_tensors="pt")
            label_rows = [
                row["labels"] + [-100] * (batch["input_ids"].shape[1] - len(row["labels"]))
                for row in features
            ]
            batch["labels"] = torch.tensor(label_rows, dtype=torch.long)
            return batch

    args.output_dir.mkdir(parents=True, exist_ok=True)
    training = TrainingArguments(
        output_dir=str(args.output_dir),
        max_steps=args.max_steps,
        per_device_train_batch_size=1,
        per_device_eval_batch_size=1,
        gradient_accumulation_steps=16,
        learning_rate=2e-4,
        lr_scheduler_type="cosine",
        warmup_ratio=0.03,
        weight_decay=0.01,
        max_grad_norm=0.3,
        logging_steps=5,
        eval_strategy="steps",
        eval_steps=args.eval_steps,
        save_strategy="steps",
        save_steps=args.eval_steps,
        save_total_limit=2,
        load_best_model_at_end=True,
        metric_for_best_model="eval_loss",
        greater_is_better=False,
        bf16=True,
        gradient_checkpointing=True,
        optim="paged_adamw_8bit",
        remove_unused_columns=False,
        report_to="none",
        dataloader_pin_memory=True,
    )
    trainer = Trainer(
        model=model,
        args=training,
        train_dataset=ChatDataset(train_rows),
        eval_dataset=ChatDataset(eval_rows),
        data_collator=Collator(),
    )
    result = trainer.train()
    trainer.save_model(str(args.output_dir / "adapter"))
    tokenizer.save_pretrained(str(args.output_dir / "adapter"))
    report = {
        "base_model_id": MODEL_ID,
        "base_model_revision": MODEL_REVISION,
        "dataset_manifest_sha256": __import__("hashlib").sha256(manifest_path.read_bytes()).hexdigest(),
        "train_examples": len(train_rows),
        "validation_examples": len(eval_rows),
        "max_length": args.max_length,
        "max_steps": args.max_steps,
        "train_metrics": result.metrics,
        "final_eval_metrics": trainer.evaluate(),
        "status": "adapter_trained_not_promoted",
        "note": "Assistant-mask tokens only contribute to causal loss. Examples exceeding max_length are rejected rather than truncated. The held-out test split is not used during training.",
    }
    (args.output_dir / "training-report.json").write_text(json.dumps(report, indent=2, default=str) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2, default=str))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
