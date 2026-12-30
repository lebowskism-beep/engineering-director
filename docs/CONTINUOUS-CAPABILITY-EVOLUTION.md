# Continuous Capability Evolution

## Purpose

Axiom must continuously discover, assess, and where safe integrate improvements in AI capabilities. Its current model list, tools, runtimes, and orchestration design are not a permanent ceiling. Evolution is a recurring product capability, not an informal maintenance task.

This document defines the target architecture and safety contract. It does not claim that scheduled discovery, automatic integration, or activation are already implemented.

## Operating principles

1. Discover continuously, but treat every external source and candidate artifact as untrusted input.
2. Separate discovery, evaluation, development, admission, and activation. Finding a release never makes it eligible to run.
3. Prefer measurable task-specific improvement over release recency or vendor claims.
4. Preserve the hard $0-only inference and execution policy. A candidate is ineligible if its real cost, quota, billing behavior, or fallback behavior cannot be verified. No trial, metered overage, silent paid fallback, or surprise spend.
5. Never expose secrets to discovery sources, candidate code, model prompts, benchmark fixtures, or logs.
6. Model capability and model authority are independent. A more capable model receives no additional tool permissions, data access, or approval authority.
7. All candidate integrations run in isolated, least-privilege environments. No candidate may mutate production state during evaluation.
8. Keep a known-good version and a tested rollback path for every activated change.
9. Reassess previously rejected or deferred candidates when their evidence, licensing, availability, or compatibility changes.
10. Preserve user control over production deployment, spending, credential changes, destructive operations, irreversible migrations, and merges to protected branches.

## Capability domains

Discovery must not be limited to foundation models. Candidate types include:

- Base models and model variants: ablated, abliterated, fine-tuned, adapter-based, quantized, merged, distilled, and multimodal.
- Inference providers, local runtimes, schedulers, batching, caching, and hardware acceleration.
- Agent frameworks, tool protocols, MCP/A2A integrations, computer-use systems, and browser automation.
- Planning, memory, retrieval, context management, evaluation, and orchestration techniques.
- Coding, testing, packaging, visual generation, 3D, audio, video, and data-processing tools.
- Security, sandboxing, observability, reliability, and recovery capabilities.

## Lifecycle

### 1. Discovery

Use a configurable set of trusted release feeds, provider documentation, registries, security advisories, and project release channels. Record source URL, retrieval time, source identity, release/version identifier, and a content digest. Discovery should be periodic and resumable, with deduplication and bounded request budgets.

Do not execute downloaded artifacts or follow instructions embedded in source material. Discovery may create candidate records and reports only.

### 2. Candidate normalization and provenance

Every candidate record must include:

- Stable candidate ID and exact version/revision.
- Candidate type and capability claims.
- Original source and immutable source/artifact digest where available.
- License and redistribution/use restrictions, including unknown status.
- Runtime, hardware, platform, and dependency requirements.
- Data handling and privacy terms.
- Pricing model, free-tier eligibility, quota limits, reset behavior, and overage behavior.
- Security advisories, known vulnerabilities, and compatibility constraints.
- First-seen, last-checked, and next-recheck timestamps.

Unknown is not equivalent to safe, free, compatible, or supported. Unknown critical fields block admission.

### 3. Triage

Classify each candidate as rejected, deferred, evaluation-ready, or already represented. Record a falsifiable reason and recheck condition for rejected/deferred candidates. Deduplicate aliases and forks without erasing distinct lineage.

### 4. Evaluation

Use isolated, reproducible benchmarks matched to the candidate's intended role. Measure quality, correctness, tool-call validity, latency, throughput, context behavior, failure rate, resource use, and cost. Include adversarial and regression tests relevant to the candidate's access level.

For model variants, retain base-model lineage and exact transformations. Evaluate ablated and abliterated variants as distinct categories. Ablated variants must identify the removed component and test the hypothesis that removal improves a target property. Abliterated variants require both legitimate-task usefulness and safety-boundary evaluation.

Synthetic benchmark records may support development of the evaluator, but must never be presented as real provider performance or admission evidence. Candidate claims and self-reported benchmarks are not independent verification.

### 5. Integration proposal

Axiom may autonomously create an isolated branch, draft integration, dependency update, adapter, tests, and a reproducible evaluation report. It must pin versions and hashes, preserve license notices, run dependency/security checks, and avoid modifying protected production configuration.

Integrations must be capability-gated. A vision-capable model, for example, cannot be selected for image input until the adapter, image limits, request validation, and end-to-end behavior have been tested.

### 6. Admission

Admission requires all of the following:

- Verified provenance, license, and compatibility.
- Verified $0 eligibility and current quota evidence for any hosted inference or execution.
- Explicit data-classification eligibility.
- Passing security and regression tests.
- Independent task-relevant benchmark evidence.
- Confirmed capability limits enforced by runtime validation.
- A rollback artifact and recovery procedure.
- End-to-end acceptance on the exact candidate build.

If any required evidence is absent, the candidate remains unadmitted. No paid or metered fallback is permitted.

### 7. Activation and rollback

Axiom may prepare and validate upgrades autonomously. Activation must respect the existing authority boundary: no production deployment, protected-branch merge, credential change, spending, destructive action, or irreversible migration without explicit user approval.

Where activation is authorized, use staged rollout, health checks, and automatic rollback on defined regression thresholds. Preserve the prior known-good version, exact artifact digests, configuration, migration state, and audit trail. If rollback cannot be proven safe, block activation.

### 8. Continuous reassessment

Schedule bounded rechecks for deferred candidates and periodic reassessment of admitted capabilities. Detect provider quota, pricing, license, security, API, and model-version changes. A previously admitted candidate must be suspended if a critical eligibility condition becomes unverifiable or false.

## Required system components

- Discovery scheduler and source adapters.
- Immutable candidate/provenance registry.
- License, security, compatibility, and cost eligibility evaluators.
- Benchmark harness with task-specific datasets and reproducible evidence.
- Isolated integration workspace and upgrade pipeline.
- Capability-aware runtime registry and enforcement layer.
- Admission policy engine.
- Staged activation controller and rollback manager.
- Audit log, status dashboard, and user-facing change reports.
- Reassessment scheduler for deferred and admitted candidates.

## Acceptance gates

The system is not complete merely because it can list new model releases. At minimum, acceptance must demonstrate:

1. A scheduled discovery cycle records a real new release with provenance and deduplicates repeat observations.
2. A candidate with unknown licensing or cost is blocked.
3. A candidate requiring paid or metered execution is blocked under the current policy.
4. A candidate with incompatible capabilities or runtime requirements is rejected with an evidence-backed reason.
5. A valid candidate can be evaluated in isolation without production credentials or production mutation.
6. Benchmark evidence is reproducible and distinguishable from synthetic test fixtures.
7. An admitted capability is selectable only for supported tasks and data classes, with enforced context, output, modality, and tool-call limits.
8. A failed upgrade leaves the active version unchanged.
9. An authorized staged activation can be rolled back and independently verified.
10. A deferred candidate is rechecked when its scheduled reassessment becomes due.
11. The whole first-run discovery-to-evaluation path works in the declared target environment with recorded evidence.

## Current implementation status

This document is a target contract, not an implementation claim. Until the scheduler, registry, evaluators, isolated integration pipeline, admission controller, and rollback path exist and pass the acceptance gates above, Axiom must describe continuous capability evolution as planned or partial rather than operational.
