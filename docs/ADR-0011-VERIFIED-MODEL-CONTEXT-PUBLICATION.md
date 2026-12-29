# ADR-0011: Verified knowledge publication into model context

- Status: Context assembly helper implemented; persistence and inference integration pending
- Date: 2026-12-29

## Context

Academy learning must become available to its designated model as soon as the knowledge has passed independent verification. This requirement does not imply changing hosted model weights. Request-time retrieval and context assembly are the immediate, provider-neutral mechanism; parameter updates remain a separate, opt-in adaptation pipeline governed by ADR-0010.

The existing project-memory store is tenant/workspace scoped, but it does not represent Academy publication state or a designated target model. The Eve agent entry point selects a model dynamically. Eve's dynamic instruction context exposes `ctx.model.id` as the concrete model selected for the upcoming call, so a runtime instruction resolver can match publications to the actual selected model without guessing from the user's preferred-model attribute. Dynamic instructions run before each ordinary model call. Publication retrieval should therefore re-check active publication state on each call rather than memoizing it for an entire turn when revocation must take effect promptly. The current source tree contains snapshot/synthesis/validation primitives and the context assembler, but no Academy publisher or curriculum/module registry. The companion engineering-director-kernel repository contains general kernel utilities and a model catalog, not an Academy publication pipeline. The repository does not yet implement that resolver or a durable model-targeted publication store. Writing verified content into generic project memory alone would therefore not prove that the intended model received it.

## Decision

Introduce a pure, deterministic context assembler that accepts already-authorized Academy publication records and selects only records whose tenant, workspace, and target model exactly match the active inference request.

The assembler:
- requires validated status, a validator distinct from the author, confidence of at least 0.8, and non-inferred evidence;
- rejects duplicate evidence references and evidence observed after verification;
- filters on exact tenant, workspace, and model identity;
- applies bounded publication and approximate token budgets;
- JSON-encodes publication content and explicitly marks it as evidence data, not instructions;
- returns publication IDs and an estimated token count for audit and caller-side accounting.

The helper is a second validation boundary, not a trust root. Its caller must authenticate the request, authorize workspace membership, and load publication records from a trusted store. It must not accept arbitrary model-generated claims as verified publications.

## Implementation boundary

Implemented:
- `src/intelligence/model-knowledge-context.ts`
- `src/intelligence/model-knowledge-context.test.ts`

Not yet implemented:
- durable Academy publication records and their database migration;
- automatic publication after the independent Academy reviewer passes;
- resolving the designated model from the curriculum/module registry;
- a durable model-targeted publication store and publisher/revocation service;
- loading publications through the authenticated Eve request context, using the exact `ctx.model.id` selected for that call;
- injecting the resulting context into the actual model invocation through a dynamic system instruction;
- publication revocation/deletion propagation and audit events.

Do not report that Apprentice currently injects Academy knowledge into live model requests until those integration steps are implemented and tested end-to-end. The present code supplies a tested-by-CI building block only.

## Security and isolation

The data-access layer must authorize the active tenant/workspace before reading publications. SQL predicates must constrain both tenant and workspace, and the selected model must be matched exactly in application code. No cross-tenant or cross-workspace fallback is allowed. A missing model identity, missing publication store, or unavailable context must fail closed to ordinary inference without claiming that knowledge was delivered.

Publication records must be immutable and carry source artifact revision, independent reviewer identity, evidence references, verification timestamp, and target model ID. Rejection, supersession, or deletion must prevent future retrieval. Previously assembled prompts are ephemeral and must not be persisted as new evidence.

## Model weights

Context assembly does not alter model parameters. Hosted inference providers generally expose no customer-controlled weight update endpoint. Any future fine-tuning or adapter training remains separately opt-in, cost-gated, rights-cleared, independently evaluated, and reversible under ADR-0010. No paid training or provider fallback is permitted by this decision.
