# ADR-0010: Governed model learning and adaptation

- Status: Proposed for implementation
- Date: 2026-12-24
- Scope: Training data governance, fine-tuning experiments, model evaluation, candidate promotion, rollback, and recursive improvement of model-assisted engineering workflows.

## Context

Engineering Director should improve from verified engineering experience. Retrieval and project memory improve the context supplied to a model, but they do not change the model's learned parameters. Some recurring engineering tasks may benefit from adaptation using curated examples, preference data, or specialist models. Any such improvement must be measurable, reversible, privacy-preserving, and subordinate to the product's existing authorization and billing rules.

The system must distinguish four mechanisms:

1. **Retrieval and memory**: provide relevant, provenance-linked project knowledge at inference time. No model weights change.
2. **Prompt and workflow optimization**: improve task decomposition, tool sequencing, role instructions, and evaluation-backed templates. Changes remain versioned application artifacts.
3. **Model adaptation**: supervised fine-tuning, preference optimization, distillation, or parameter-efficient methods such as LoRA/QLoRA on supported open-weight models.
4. **Pretraining or continued pretraining**: change broad model capabilities using large corpora and substantial compute. This is a separate research program, not an assumed product capability.

Do not claim a model has learned from a task merely because a memory record was saved or retrieved.

## Decision

Implement model learning as a governed experimental pipeline. No training job runs by default. Dataset curation, training configuration, evaluation, and model promotion are separate auditable stages. Candidate models are isolated from production routing until they pass independent evaluation and required approvals.

### Eligible learning signals

Candidate training/evaluation material may be derived from:
- verified issue-to-fix histories and accepted code changes;
- reproducible test failures and verified repairs;
- reviewed engineering plans and task decompositions;
- explicit user corrections and preference feedback, when permitted for this purpose;
- independently reviewed tool-use traces and successful workflows;
- preference comparisons between candidate outputs, with rationale and provenance.

An execution trace is not automatically a good training example. Exclude incomplete, ambiguous, unreviewed, speculative, or failed work unless deliberately labeled as a negative or diagnostic example for a specific evaluation.

### Dataset governance

Every example must have:
- stable example ID and source-case ID;
- tenant/project scope and access classification;
- original evidence references, source revision, and creation timestamp;
- purpose and permitted-use classification;
- quality-review status and reviewer;
- explicit data-rights clearance;
- secret and personal-data scan results;
- transformation history and parent-example lineage;
- dataset version and split assignment.

Secrets, credentials, private keys, tokens, and sensitive personal data are excluded from training datasets. Redaction is not proof of rights clearance. Dataset inclusion requires the appropriate rights and purpose authorization. Tenant data is never pooled across tenants by default. Project-level training data remains project-scoped unless an explicit, separately recorded authorization permits broader use.

Maintain separate train, validation, test, and sealed benchmark sets. Prevent source-case overlap and derived-example lineage leakage across splits. Benchmark examples must not be generated from training examples or exposed to the trainer. Preserve a reproducible dataset manifest and checksum for every run. Support deletion and derived-artifact invalidation where source data is withdrawn or deleted.

### Training methods and model scope

Evaluate methods in order of cost and operational complexity:
1. retrieval and memory improvements;
2. versioned prompt/workflow optimization;
3. small specialist adapters using LoRA/QLoRA where the base model and license permit;
4. supervised fine-tuning and preference optimization where supported;
5. distillation from validated high-quality workflows into a smaller specialist model;
6. continued pretraining only after a separate feasibility, rights, compute, and cost review.

Record base model identity and revision, license, tokenizer, adapter method, hyperparameters, dataset version, seed, training code revision, compute environment, runtime, and measured cost. Never imply that a model is trainable merely because it is accessible through an inference API. Provider-hosted models may not expose weight adaptation. Local or open-weight models are preferred for experiments requiring parameter updates, subject to license and hardware constraints.

### Experiment isolation and resource policy

Each experiment has an owner, purpose, budget, maximum duration, compute ceiling, cancellation path, and artifact retention policy. Default to local or explicitly free resources when technically viable. A free inference endpoint does not imply free training compute. No paid GPU, hosted training service, premium API, or usage beyond a free-tier allowance may be started without explicit user approval. Never silently fall back from a free resource to a paid one.

Training is opt-in per dataset and experiment. Do not train on raw conversations by default. Do not create or change provider credentials. Do not upload private project data to third-party training infrastructure without explicit approval and a documented data-processing/privacy review.

### Evaluation and promotion

Every candidate is compared against a named baseline on the same versioned evaluation suite. Evaluation must use independent held-out data and include:
- task correctness and acceptance-criteria completion;
- repository-specific coding and test performance;
- tool-use reliability and bounded execution;
- hallucination and unsupported-claim rate;
- security, privacy, and prompt-injection resistance;
- regression checks for existing product capabilities;
- latency, memory, and inference cost;
- license and deployment compatibility.

Report aggregate metrics and task-class breakdowns, sample sizes, uncertainty, failure examples, and evaluator version. Hard safety, privacy, licensing, and billing gates cannot be traded for a higher average score. Promotion requires an independent evaluator, no critical regression, all hard gates passing, and a predeclared minimum improvement threshold. A candidate that fails remains isolated and cannot enter default routing.

Promoted models use staged rollout, explicit model/version pinning, monitoring, and immediate rollback to the previous known-good model. Training artifacts and evaluation reports remain traceable to their dataset snapshot and source evidence.

### Recursive learning and meta-learning

Knowledge Synthesis may propose changes to dataset curation rules, benchmark coverage, evidence weighting, evaluation methods, or experiment thresholds. Such proposals must be tested against historical and held-out cases before adoption. The system must track the lineage of data, generated examples, models, and evaluations to prevent circular self-confirmation.

Meta-learning may automatically tune low-risk operational thresholds only within preapproved bounds and after offline evaluation. It may not autonomously alter security policy, permissions, privacy classification, billing policy, approval boundaries, data-retention rules, or production model routing. Those changes require human approval and ordinary reviewed code/configuration changes.

### User controls and auditability

Expose:
- whether a task used memory, prompt/workflow optimization, or an adapted model;
- the model and adapter version used;
- what dataset and evidence lineage informed an experiment;
- experiment status, resource usage, and measured cost;
- evaluation results, regressions, promotion decision, and rollback history;
- dataset export, deletion, and opt-out controls.

Keep model learning separate from ordinary inference. Users must be able to disable training for a project without disabling project memory or normal model use.

## Implementation phases

1. **Training contracts**: dataset/example schemas, rights and privacy gates, split isolation, lineage, experiment lifecycle, and deterministic tests.
2. **Evaluation harness**: versioned task suites, baseline comparison, independent held-out evaluation, hard safety gates, and report format.
3. **Dataset curation**: candidate extraction from verified work, redaction, review queue, explicit opt-in, export manifests, and deletion propagation.
4. **Experiment registry**: model/base revision, adapter configuration, resource ceilings, provenance, and run lifecycle.
5. **Local adapter proof of concept**: evaluate supported open-weight models and LoRA/QLoRA feasibility using available non-billable compute only.
6. **Specialist adaptation**: train one narrowly scoped candidate only after dataset and evaluation gates pass.
7. **Staged promotion**: isolated candidate routing, shadow evaluation, canary, monitoring, and rollback.
8. **Meta-learning**: evaluate bounded changes to curation and evaluation processes using historical replay and independent benchmarks.

## Acceptance criteria

- Memory retrieval is never represented as model training.
- Training is disabled by default and explicitly enabled per dataset and experiment.
- Dataset records include scope, purpose, provenance, rights clearance, privacy scan, review status, and lineage.
- Secrets and sensitive personal data are rejected; tenant and project isolation are tested.
- Train/validation/test/benchmark splits cannot leak through source-case or derived-example lineage.
- Training runs have deterministic configuration manifests, bounded resources, cancellation, and cost accounting.
- Paid compute and paid services cannot be selected without explicit approval.
- Candidate evaluation uses independent held-out data and a named baseline.
- Hard security, privacy, licensing, and billing gates are mandatory.
- No candidate is promoted by its own author or on the basis of training-set performance alone.
- Promotion is reversible and includes rollback to a known-good model.
- Model, dataset, and evaluation lineage can be inspected and audited.
- Meta-learning cannot change security, permissions, billing, privacy, retention, or approval boundaries.

## Non-goals

- Automatically training on all user conversations or repository content.
- Full foundation-model pretraining as a default product capability.
- Treating synthetic data volume as evidence of quality.
- Allowing model weights to grant permissions or override application policy.
- Automatically spending money or sending private data to external training services.
