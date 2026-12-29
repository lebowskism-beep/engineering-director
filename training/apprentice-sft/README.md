# Apprentice verified SFT dataset pipeline

This directory prepares supervised fine-tuning data from independently approved Academy work. It is a data-preparation stage, not a trainer or model publisher.

## Input contract

JSON Lines records must include:
- schema version 1, unique example ID, and group ID;
- approved status and distinct author/reviewer identities;
- exact target model, base model, and immutable base-model revision;
- verification timestamp;
- explicit rights clearance and consent status;
- source artifact reference, revision, and SHA-256;
- evidence references with SHA-256 and an allowed evidence kind;
- alternating user/assistant messages, optionally preceded by one system message.

The builder rejects records that fail this contract. It also rejects common credential patterns and likely email, phone, and SSN values. This is a conservative first-pass filter, not a complete PII or secret detector. Upstream review and scanning remain mandatory. Rejection logs contain reason counts, not rejected content.

## Run

Use Python 3.10+ and only the standard library:

~~~bash
python training/apprentice-sft/build_sft_dataset.py \
  --input /path/to/independently-approved.jsonl \
  --output-dir /path/to/sft-dataset \
  --target-model-id apprentice-designated \
  --base-model-id org/exact-checkpoint \
  --base-model-revision IMMUTABLE_COMMIT_OR_REVISION
~~~

Outputs are train.jsonl, validation.jsonl, test.jsonl, and manifest.json. The manifest records model identity, deterministic group split policy, counts, rejection counts, per-example provenance, and SHA-256 hashes for all split files.

Splits are grouped by group_id to reduce leakage between related examples. The split hash is deterministic but not stratified; inspect task balance before training.

## Tests

~~~bash
python -m unittest discover -s training/apprentice-sft/tests -v
~~~

## Explicit non-goals

- The builder does not fetch Academy records or establish their trust. An authenticated publisher must export records only after independent approval.
- It does not assume the designated hosted model is a downloadable checkpoint. Base model and immutable revision must identify the exact open-weight checkpoint.
- It does not download weights, train, create LoRA adapters, or change parameters.
- It does not deploy an adapter or change Apprentice routing.

Training requires confirmation of checkpoint identity, tokenizer/chat template, license, hardware fit, and a baseline evaluation. Adapter promotion requires held-out evaluation, regression and safety tests, provenance review, and an explicit reversible deployment path. The OpenRouter-hosted designated model remains unchanged by this pipeline.
