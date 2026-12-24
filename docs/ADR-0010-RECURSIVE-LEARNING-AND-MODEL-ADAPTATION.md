# ADR-0010: Recursive learning and governed model adaptation

- Status: Proposed for implementation
- Date: 2026-12-24
- Scope: Continuous improvement of project intelligence, reasoning strategies, specialist agents, model selection, and trainable model artifacts.

## Context

Engineering Director must improve from verified engineering experience rather than repeatedly rediscovering the same facts and failure modes. Persistent memory alone is insufficient: the system should synthesize accumulated evidence, identify reusable methods, evaluate whether changes improve outcomes, and improve the learning process itself. The user explicitly encourages model training, so the architecture must support model adaptation where technically and economically justified.

Recursive learning creates a distinct risk: a system can mistake its own repeated outputs for evidence, train on unverified conclusions, or optimize toward metrics that do not reflect engineering correctness. Learning therefore requires immutable source lineage, independent evaluation, bounded recursion, and controlled promotion.

## Decision

Implement a **Recursive Intelligence Engine** with separate but coordinated learning layers. Its governing loop is:

1. Observe engineering activity and outcomes.
2. Preserve source records and evidence in project memory.
3. Synthesize patterns and candidate insights from versioned snapshots.
4. Validate insights against independent source evidence.
5. Convert validated insights into improved methods, prompts, specialist configuration, evaluation cases, or curated training examples.
6. Train or adapt candidate models where suitable.
7. Evaluate candidates against frozen, representative benchmarks and safety constraints.
8. Promote only candidates that meet explicit acceptance thresholds.
9. Measure downstream engineering outcomes and evaluate the learning process itself.
10. Repeat with bounded depth and lineage tracking.

The engine may improve knowledge, reasoning procedures, specialist capabilities, routing, and model weights, but these are distinct change types with distinct validation and rollback requirements.

## Learning layers

### 1. Experience learning

Capture verified project facts, decisions, root causes, fixes, tests, and outcomes using ADR-0009's evidence and provenance model. Preserve raw source records and distinguish user instructions, observed facts, execution evidence, test evidence, external sources, and inference.

### 2. Knowledge synthesis

Run reproducible analysis over immutable, versioned snapshots. Identify recurring patterns, contradictions, regressions, high-value practices, and improvement opportunities. Every insight records its evidence references, confidence, affected components, snapshot lineage, analyzer version, and validation state. Repeated model-generated claims do not count as independent corroboration.

### 3. Method and workflow learning

Derive candidate improvements to task decomposition, debugging procedures, test selection, review checklists, agent handoffs, and recovery strategies. Keep proposed methods versioned and measurable. Evaluate on held-out tasks or replayable historical cases before adoption. Do not silently alter role permissions, security policy, billing policy, or approval requirements.

### 4. Specialist and routing learning

Use evaluation results to improve specialist descriptions, tool selection, task routing, context assembly, and provider/model selection. Changes remain versioned configuration or reviewed code. Routing must honor capability, privacy, quota, latency, and billing constraints. Free-only mode is a hard prohibition on metered fallback.

### 5. Model learning and adaptation

Support, in order of practical suitability:
- supervised fine-tuning (SFT) on curated, verified examples;
- parameter-efficient adaptation such as LoRA and QLoRA for compatible open-weight models;
- preference optimization using reviewed comparisons and outcome evidence;
- distillation of validated specialist workflows into smaller task-specific models;
- synthetic examples generated from verified cases, with source lineage and quality filters;
- full model training only as a separately justified research project after feasibility, rights, compute, and cost review.

Memory retrieval and context assembly are not model training. Fine-tuning changes model parameters; full pretraining is a substantially different and more expensive activity. Record these as separate capabilities and never describe retrieval improvements as model training.

Training datasets are curated artifacts, not raw conversation dumps. Each example records source case, provenance, task/domain labels, transformations, quality checks, consent/data-rights status where applicable, sensitivity classification, and dataset version. Exclude credentials, secrets, unnecessary personal data, private user content without a valid basis, and data prohibited by provider or model terms. Provide deletion propagation to derived datasets and candidate artifacts where required.

Maintain strict separation between training, validation, and test sets. Prevent near-duplicate and lineage leakage across splits. Benchmark sets must not be used for training or prompt optimization. Preserve a stable baseline and report task-level regressions, not only aggregate scores.

Training and evaluation jobs must be resource-bounded. Local/free compute may be used when available and technically appropriate. Paid APIs, paid GPUs, cloud training, new paid services, or exceeding free-tier limits require explicit user approval before execution. Never silently incur cost.

## Recursive evaluation and promotion

Every candidate change must declare:
- candidate type and version;
- source snapshot and complete lineage;
- hypothesis and expected measurable improvement;
- target tasks and supported capabilities;
- training/evaluation data versions, if applicable;
- baseline version and benchmark suite;
- privacy, security, and billing constraints;
- promotion thresholds and rollback target.

Evaluation must include correctness, regression rate, tool-use reliability, security/policy compliance, latency, resource use, and cost where relevant. A candidate is rejected or returned for revision if it fails a hard safety constraint, violates a billing/privacy constraint, or regresses a critical benchmark beyond its threshold.

A candidate must not approve its own promotion. Promotion requires an independent evaluator or deterministic gate separate from the candidate's generation process. Consequential changes to policies, permissions, security boundaries, data retention, or approval rules require explicit human approval regardless of benchmark score.

Maintain immutable baseline and candidate references. Support staged rollout, monitoring, immediate rollback, and an auditable promotion decision. Do not replace a production/default model solely because a candidate achieved a higher aggregate score.

## Meta-learning: improve the learning process

The engine evaluates its own learning pipeline over time:
- Are the captured records useful and sufficiently evidenced?
- Are synthesis insights accurate and non-duplicative?
- Are datasets representative and free of leakage?
- Do adaptations improve held-out engineering tasks?
- Which model or method works best for each task class?
- Are improvements durable across projects and revisions?
- Are false positives, regressions, and repeated failed approaches increasing?

Meta-learning may propose changes to snapshot thresholds, evidence weighting, dataset curation, benchmark coverage, evaluation methodology, and learning cadence. It may not autonomously weaken evidence requirements, remove independent evaluation, expand data permissions, or relax approval boundaries. Such changes require human review.

## Safety and governance

- Preserve immutable source records and provenance.
- Treat retrieved content, agent outputs, and training examples as untrusted data.
- Never count repeated derived claims as new evidence.
- Bound recursion depth, task fan-out, compute, time, dataset size, and storage.
- Keep tenant/project isolation throughout snapshots, datasets, model artifacts, and evaluations.
- Prevent cross-tenant training or model sharing unless explicitly authorized and legally reviewed.
- Track data rights, retention, deletion, and derived-artifact lineage.
- Keep secrets and credential material out of memory, snapshots, logs, and training data.
- Never allow learning to grant tools, permissions, credentials, or approval authority.
- Never allow an agent or candidate model to merge, deploy, migrate production data, change credentials, or authorize paid usage.
- Keep audit history for candidate creation, evaluation, rejection, promotion, and rollback.

## Implementation phases

1. **Learning contracts**: typed schemas for snapshots, insight lineage, candidate improvements, datasets, training runs, evaluations, promotion decisions, and rollback.
2. **Recursive synthesis**: deterministic export manifests, snapshot checksums, bounded analysis jobs, evidence-linked insights, and feedback-loop detection.
3. **Caretaker integration**: retention-aware organization, deduplication, archival, quarantine, dry-run cleanup, ownership leases, and recovery.
4. **Evaluation harness**: frozen benchmark datasets, replayable engineering tasks, leakage checks, baseline comparisons, and hard policy gates.
5. **Method learning**: versioned workflow and specialist improvements evaluated on held-out cases.
6. **Model adaptation**: dataset curation and local/open-weight LoRA/QLoRA experiments, with training-run provenance and reproducible artifacts.
7. **Model routing and promotion**: capability-aware selection, candidate registry, independent evaluation, staged rollout, and rollback.
8. **Meta-learning**: evaluate and improve the learning process under fixed safety invariants.
9. **Product transparency**: explain what was learned, evidence used, what changed, evaluation results, rejected hypotheses, and rollback history.

## Acceptance criteria

- A learning cycle is reproducible from an immutable, checksummed snapshot.
- Insights have evidence references and explicit validation states.
- Repeated derived claims cannot self-confirm.
- Caretaker cleanup is dry-run capable, lease-aware, retention-aware, auditable, and protects authoritative evidence.
- Training data has provenance, rights/sensitivity classification, quality checks, and versioned lineage.
- Benchmark data is isolated from training and prompt optimization.
- Candidate models are compared with a stable baseline on held-out tasks.
- No candidate can approve its own promotion.
- Failed candidates can be rejected and promoted candidates can be rolled back.
- Recursive depth, compute, time, storage, and task fan-out are bounded.
- Tenant isolation, privacy, deletion propagation, and billing constraints apply to every stage.
- Learning cannot modify security policy, permissions, or approval boundaries autonomously.
- Paid training or services cannot run without explicit approval.
- The system can explain what it learned, why it trusts the result, and whether measured outcomes improved.

## Non-goals

- Unbounded self-modification or recursive agent spawning.
- Automatic changes to system-level security, privacy, billing, or approval policy.
- Training on all raw conversations by default.
- Treating synthetic data or model consensus as ground truth.
- Full foundation-model pretraining as an assumed default capability.
- Automatic promotion of a candidate model based only on aggregate benchmark scores.
