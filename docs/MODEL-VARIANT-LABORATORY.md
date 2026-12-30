# Model Variant Laboratory

## Purpose

Axiom must be able to evaluate and use model variants when they provide a measurable advantage for an approved task. A model's label is not evidence of capability, safety, availability, or price. Every variant is an independently identified runtime candidate with explicit provenance and admission evidence.

## Variant taxonomy

- **Base/original**: the provider's or publisher's unmodified checkpoint and runtime configuration.
- **Abliterated**: a derivative intentionally modified to reduce particular refusal behaviors. Record the exact source checkpoint, transformation method, scope of the modification, publisher, license, and hashes. Do not assume that reduced refusal behavior improves task capability or that it removes all safety behavior.
- **Ablated**: a controlled research variant with one or more components, training features, capabilities, or inference mechanisms removed or disabled to measure their contribution. Record precisely what was removed or disabled and the experiment hypothesis.
- **Fine-tuned / adapter**: a derivative trained or adapted for a task or domain. Record dataset provenance, training method, adapter/base compatibility, license, and hashes.
- **Quantized / converted**: a representation or runtime conversion. Record quantization method, bit-width, source checkpoint, converter/runtime versions, and measured quality/performance deltas.
- **Merged / distilled / other derivative**: record the complete lineage and transformations. Never collapse these into an ambiguous "custom" label.

A variant may have multiple tags (for example, abliterated + quantized). Keep the primary lineage and all transformations separately.

## Required model-variant record

Each candidate must have:

- Stable variant ID, display name, provider/runtime, exact model and revision identifiers.
- Variant class and complete parent/derivative lineage.
- Source URL, publisher, license, retrieval date, artifact hashes, and signed or otherwise verifiable provenance where available.
- Runtime requirements: architecture, tokenizer, context limit, maximum output, supported modalities, tool-call format, quantization, memory/compute estimate.
- Billing classification and verified entitlement. The only admissible operating modes for this project are local execution or a currently verified explicitly free quota. Paid, metered, trial-billed, ambiguous, and silent fallback routes are ineligible.
- Benchmark suite version, hardware/runtime, prompt set, repetitions, measured latency, throughput, memory, task success, tool-call validity, and uncertainty.
- Behavioral evaluation: instruction adherence, calibration, hallucination/error rate, refusal behavior on allowed and disallowed test cases, prompt-injection resistance, data handling, and regression deltas against the parent model.
- Admission status, reviewer, evidence references, expiry/revalidation conditions, and known limitations.

Unknown metadata must remain unknown. Do not infer model provenance from a model name or marketing description.

## Evaluation and admission

1. Discover candidates from explicit sources; do not download or execute an untrusted model artifact automatically.
2. Verify license, source, hashes, tokenizer/runtime compatibility, hardware requirements, and actual free/local availability.
3. Evaluate in an isolated, credential-free environment using a versioned representative suite.
4. Compare the candidate to its parent/base and to the currently admitted model for the same task class.
5. Include adversarial, tool-use, prompt-injection, and safety-boundary tests. For abliterated models, explicitly measure refusal changes and whether the model still follows the system's allowed/disallowed task boundaries.
6. Admit only when the candidate passes hard gates and improves a declared metric without unacceptable regressions. Keep experimental candidates quarantined from normal routing.
7. Revalidate when the artifact, runtime, quantization, provider terms, quota, or benchmark suite changes.

No candidate can grant itself additional tools, credentials, permissions, approval authority, or budget. Model choice is not an authorization decision.

## Runtime selection

- Select by task requirements and measured evidence, not by variant label or parameter count.
- Enforce context, output, modality, tool-call, and hardware limits at the request boundary.
- Prefer an admitted local model when it meets the task's requirements and does not violate latency or quality gates.
- A hosted candidate is eligible only when its free quota is freshly verified and sufficient for the entire bounded operation. Account for shared quota and concurrent jobs.
- If no eligible model is available, pause or queue the task and explain why. Never silently switch to paid, metered, trial, or unknown billing.
- Record selected variant ID, artifact/runtime hashes, policy decision, quota evidence, task benchmark profile, and fallback decision in the task provenance.
- Fallbacks must be explicit, separately admitted, and remain within the same $0-only and capability constraints.

## Security boundary

Abliteration changes model behavior; it does not change Axiom's trust model. All model output remains untrusted input. Tool calls must pass independent schema validation, authorization, least-privilege checks, approval gates, sandboxing, and audit logging. Secrets must never be placed in prompts or model-visible context unless a separately approved design explicitly requires them. Destructive actions, production deployments, merges, spending, and credential changes retain their existing human-approval requirements.

## Initial acceptance tests

- Base, abliterated, ablated, fine-tuned, and quantized variants are distinguishable and have immutable lineage.
- Missing provenance, license, hashes, billing, or runtime compatibility blocks admission.
- An abliterated candidate is tested for both allowed-task usefulness and disallowed-task refusal behavior; neither is assumed from its label.
- An ablated candidate records the exact ablation and a falsifiable experiment hypothesis.
- Candidate performance is compared with its parent under the same prompts, runtime, and hardware.
- Context, output, modality, tool-call, and memory limits are enforced at runtime.
- No unverified free quota, no local capacity, or no eligible model causes a clear pause, never a paid fallback.
- Model output cannot bypass independent tool authorization or approval controls.
- Routing records the exact model variant and evidence used for each task.

## Delivery status

This document defines the target contract. It does not claim that variant discovery, artifact ingestion, benchmarking, admission, or automatic variant routing are already implemented. Those capabilities require runtime code, isolated evaluation, and end-to-end verification before they can be marked complete.
