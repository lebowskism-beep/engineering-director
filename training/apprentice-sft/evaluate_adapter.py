#!/usr/bin/env python3
"""Generate paired base-vs-adapter predictions from the untouched held-out test split.

Writes a blinded human-review file and a separate key. No automatic promotion occurs.
"""
from __future__ import annotations
import argparse, hashlib, json
from pathlib import Path

MODEL_ID = "Qwen/Qwen3.5-2B-Base"
MODEL_REVISION = "b1485b2fa6dfa1287294f269f5fb618e03d52d7c"

def read_test(path: Path):
    rows = []
    with path.open(encoding="utf-8") as handle:
        for line_no, line in enumerate(handle, 1):
            if not line.strip():
                continue
            row = json.loads(line)
            messages = row.get("messages")
            if not isinstance(messages, list) or len(messages) < 2 or messages[-1].get("role") != "assistant":
                raise ValueError(f"{path}:{line_no}: expected conversation ending in assistant reference")
            rows.append(messages)
    if not rows:
        raise ValueError("held-out test split is empty")
    return rows

def generate(model, tokenizer, prompt_messages, max_new_tokens: int):
    import torch
    encoded = tokenizer.apply_chat_template(
        prompt_messages,
        tokenize=True,
        add_generation_prompt=True,
        enable_thinking=False,
        return_tensors="pt",
    )
    if isinstance(encoded, dict):
        inputs = {k: v.to(model.device) for k, v in encoded.items() if hasattr(v, "to")}
        input_ids = inputs["input_ids"]
    else:
        input_ids = encoded.to(model.device)
        inputs = {"input_ids": input_ids, "attention_mask": torch.ones_like(input_ids)}
    with torch.inference_mode():
        output = model.generate(
            **inputs,
            max_new_tokens=max_new_tokens,
            do_sample=False,
            use_cache=True,
        )
    return tokenizer.decode(output[0, input_ids.shape[-1]:], skip_special_tokens=True).strip()

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset-dir", required=True, type=Path)
    parser.add_argument("--adapter-dir", required=True, type=Path)
    parser.add_argument("--output-dir", required=True, type=Path)
    parser.add_argument("--max-new-tokens", type=int, default=256)
    parser.add_argument("--blind-seed", default="apprentice-blind-eval-v1")
    args = parser.parse_args()
    if not 16 <= args.max_new_tokens <= 1024:
        raise SystemExit("max-new-tokens must be between 16 and 1024")
    import torch
    from transformers import AutoProcessor, Qwen3_5ForConditionalGeneration, BitsAndBytesConfig
    from peft import PeftConfig, PeftModel
    manifest_path = args.dataset_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("base_model_id") != MODEL_ID or manifest.get("base_model_revision") != MODEL_REVISION:
        raise SystemExit("Dataset manifest does not match the pinned base checkpoint.")
    training_report_path = args.adapter_dir.parent / "training-report.json"
    if not training_report_path.is_file():
        raise SystemExit("Training report missing; adapter provenance cannot be verified.")
    training_report = json.loads(training_report_path.read_text(encoding="utf-8"))
    if training_report.get("base_model_id") != MODEL_ID or training_report.get("base_model_revision") != MODEL_REVISION:
        raise SystemExit("Training report does not match the pinned base checkpoint.")
    adapter_config = PeftConfig.from_pretrained(args.adapter_dir)
    if adapter_config.base_model_name_or_path != MODEL_ID:
        raise SystemExit("Adapter metadata names a different base model.")
    if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
        raise SystemExit("CUDA with bfloat16 support is required; no fallback is attempted.")
    if torch.cuda.mem_get_info()[1] < 7 * 1024**3:
        raise SystemExit("At least 7 GiB total GPU VRAM is required by this evaluation recipe.")

    processor = AutoProcessor.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
    tokenizer = processor.tokenizer
    quantization = BitsAndBytesConfig(
        load_in_4bit=True, bnb_4bit_quant_type="nf4",
        bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=torch.bfloat16,
    )
    base = Qwen3_5ForConditionalGeneration.from_pretrained(
        MODEL_ID, revision=MODEL_REVISION, quantization_config=quantization,
        torch_dtype=torch.bfloat16, device_map="auto",
    )
    base.eval()
    examples = read_test(args.dataset_dir / "test.jsonl")
    raw, blind, key = [], [], {}
    for index, messages in enumerate(examples):
        prompt, reference = messages[:-1], messages[-1]["content"]
        base_output = generate(base, tokenizer, prompt, args.max_new_tokens)
        raw.append({"index": index, "reference": reference, "base_output": base_output})
    adapted = PeftModel.from_pretrained(base, args.adapter_dir)
    adapted.eval()
    for index, messages in enumerate(examples):
        adapter_output = generate(adapted, tokenizer, messages[:-1], args.max_new_tokens)
        item_id = hashlib.sha256(json.dumps(messages, sort_keys=True).encode()).hexdigest()[:16]
        swap = int(hashlib.sha256((args.blind_seed + item_id).encode()).hexdigest()[:8], 16) % 2 == 1
        labels = {"A": "adapter" if swap else "base", "B": "base" if swap else "adapter"}
        outputs = {"base": raw[index]["base_output"], "adapter": adapter_output}
        blind.append({
            "item_id": item_id,
            "prompt": messages[-2]["content"] if len(messages) == 2 else messages[:-1],
            "reference_answer": raw[index]["reference"],
            "response_A": outputs[labels["A"]],
            "response_B": outputs[labels["B"]],
            "human_review": {"winner": None, "A_correct": None, "B_correct": None, "notes": None},
        })
        key[item_id] = labels
        raw[index]["adapter_output"] = adapter_output
    args.output_dir.mkdir(parents=True, exist_ok=True)
    (args.output_dir / "blind-review.jsonl").write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in blind), encoding="utf-8"
    )
    (args.output_dir / "blind-key.json").write_text(json.dumps(key, indent=2) + "\n", encoding="utf-8")
    (args.output_dir / "raw-predictions.jsonl").write_text(
        "".join(json.dumps(row, ensure_ascii=False) + "\n" for row in raw), encoding="utf-8"
    )
    report = {
        "base_model_id": MODEL_ID, "base_model_revision": MODEL_REVISION,
        "test_examples": len(examples),
        "test_split_sha256": hashlib.sha256((args.dataset_dir / "test.jsonl").read_bytes()).hexdigest(),
        "adapter_dir": str(args.adapter_dir),
        "blind_review_file": "blind-review.jsonl",
        "promotion_status": "not_promoted_human_review_required",
        "warning": "Review A/B outputs without opening blind-key.json. No automatic quality score is asserted.",
    }
    (args.output_dir / "evaluation-report.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))

if __name__ == "__main__":
    main()
