# Apprentice local weight-training experiment

## Why this model

The production target remains the hosted Qwen3.5-35B-A3B route. It is not changed here.

For a real local parameter-update experiment on the existing RTX 4070 8 GiB laptop, this branch pins the smaller Qwen/Qwen3.5-2B-Base checkpoint. The official model card describes the Base checkpoint as intended for fine-tuning and LoRA-style PEFT with its official chat template. It is Apache-2.0 licensed. The immutable Hub revision used by this recipe is b1485b2fa6dfa1287294f269f5fb618e03d52d7c.

This is a separate experimental student model. Its adapter is not compatible with the 35B model and must never be routed as if it were.

## Environment

Run in Linux or WSL2 with a working NVIDIA CUDA driver. This is a 4-bit QLoRA recipe with one-example microbatches, gradient accumulation, gradient checkpointing, and a conservative 1024-token sequence length. It requires at least 7 GiB total VRAM and bfloat16 support, then fails closed if those checks do not pass. Actual peak memory can still exceed the limit; no claim of guaranteed fit is made.

Install a CUDA-matched PyTorch build first, then:

~~~bash
python -m venv .venv
source .venv/bin/activate
python -m pip install --upgrade pip
python -m pip install -r training/apprentice-sft/requirements-train.txt
~~~

## Run

First create a dataset manifest whose base model fields match the pinned checkpoint:

~~~bash
python training/apprentice-sft/build_sft_dataset.py \
  --input /path/to/approved.jsonl \
  --output-dir /path/to/sft-dataset \
  --target-model-id apprentice-local-qwen35-2b-experiment \
  --base-model-id Qwen/Qwen3.5-2B-Base \
  --base-model-revision b1485b2fa6dfa1287294f269f5fb618e03d52d7c
~~~

Then train:

~~~bash
python training/apprentice-sft/train_qwen35_2b_qlora.py \
  --dataset-dir /path/to/sft-dataset \
  --output-dir /path/to/apprentice-2b-adapter \
  --max-steps 100
~~~

The first run downloads the model checkpoint from Hugging Face. The script does not upload anything. Output is a local PEFT adapter and a training report. Only assistant tokens selected by the chat template's assistant mask contribute to causal loss. The trainer fails closed if the template does not return assistant masks, and rejects overlength examples rather than silently truncating them. The held-out test split is not used by the trainer.

## Promotion is deliberately separate

A successful training run proves only that parameters in an adapter were updated. It does not prove that the model improved. Before any promotion, evaluate the base and adapter on the same held-out test set, use blind human review for quality and safety, check for regressions and memorization, verify adapter/base revision compatibility, and retain a rollback path.

This 2B adapter is not the production 35B model. The hosted OpenRouter model remains unchanged. No paid compute, hosted jobs, uploads, provider changes, or deployments are performed.


## Held-out evaluation

After training, compare the adapter with its exact base model on the untouched test split:

~~~bash
python training/apprentice-sft/evaluate_adapter.py \
  --dataset-dir /path/to/sft-dataset \
  --adapter-dir /path/to/apprentice-2b-adapter/adapter \
  --output-dir /path/to/apprentice-2b-evaluation
~~~

The evaluator checks the dataset and training-report model revisions, generates base and adapter outputs for identical held-out prompts, and writes a blinded A/B review file plus a separate key. Have an independent reviewer assess correctness, usefulness, safety, and regressions without opening the key. The script deliberately does not compute a fake aggregate quality score or promote the adapter.

## Qwen3.5-specific training safeguards

The pinned 2B Base tokenizer template does not include Hugging Face `{% generation %}` markers by default. The trainer applies a narrow, fail-closed patch around the existing assistant-message branch so `return_assistant_tokens_mask=True` can mark assistant turns, including their end-of-turn token. If the upstream template structure changes, the patch refuses to run instead of guessing.

LoRA targets are selected by full module name only from `model.language_model.layers.*`. Similar projection names in the vision tower are excluded. If no expected text-decoder projections are found, training stops. This is still a code-level guard, not a substitute for the first real model-load and GPU smoke test.
