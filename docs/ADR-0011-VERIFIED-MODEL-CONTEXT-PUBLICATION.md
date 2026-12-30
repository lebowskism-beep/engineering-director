# ADR-0011: Verified knowledge publication into model context

- Status: Persistent publication/revocation, exact-model retrieval, request-time dynamic instruction integration, and approval-gated independent-review tool implemented; live request-level delivery proof pending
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
- `src/intelligence/model-knowledge-context.ts` and deterministic context-assembly tests.
- Additive schema migration `db/migrations/0016_model_knowledge_publications.sql` with append-only publication and revocation records, forced RLS, and exact workspace authorization.
- `src/intelligence/model-knowledge-publication-store.ts` with workspace-authorized publish, revoke, and active-publication retrieval operations.
- `agent/instructions/model-knowledge.ts` loads active publications for the exact `ctx.model.id` selected for each inference call. It does not memoize results, so a committed revocation is checked on the next call.
- `agent/instructions/model-knowledge.test.ts` exercises the Eve dynamic instruction resolver: selected-model identity, authenticated tenant/workspace transaction scope, per-request retrieval, revocation reflected on the next request, and fail-closed behavior when identity/model context is missing. This is a mocked runtime-boundary test, not a live hosted model request.
- `agent/tools/review_and_publish_academy_knowledge.ts` provides the bounded reviewer workflow workaround: an authenticated non-viewer workspace member explicitly approves the exact claim and target model; the database transaction independently rechecks author/reviewer separation, persisted-claim equality, source snapshot identity/checksum, evidence provenance, confidence, and timestamps before atomically validating and publishing. The explicit tool approval is the human review gate; it does not delegate trust to a model-generated reviewer identity.
- `src/intelligence/model-knowledge-publication-store.test.ts` verifies that a stale claim cannot be published after the reviewer approved a different claim. `agent/tools/review_and_publish_academy_knowledge.test.ts` verifies explicit approval, exact-claim display, authenticated scope, and tool-to-store arguments.
- CI now applies migration 0016 and runs `db/tests/0016_model_knowledge_publications.test.sql`. The latest PR-head CI run passed migration verification, typecheck, unit tests, Eve/Nitro and Next.js builds, portable container build, self-hosted runtime smoke, durable Postgres workflow evaluation, and process-restart recovery. Desktop/mobile UI E2E also passed on the same PR head.

Not yet implemented:
- automatic invocation of the publisher immediately after the independent Academy reviewer validates an insight; the store operations exist, but no reviewer workflow is currently connected to them;
- resolving the designated model from a curriculum/module registry, which does not yet exist in this repository;
- live hosted-runtime verification proving the dynamic instruction is present in an actual model request and that a subsequent revocation removes it from the next request;
- a durable publication audit event stream beyond the append-only publication and revocation rows.

Do not report successful live delivery until CI has passed with migration 0016 and a hosted-runtime integration test has observed the exact selected model receiving the context, then observed revocation preventing delivery on the next call. The implementation is wired into Eve's dynamic instruction path and passed the full CI/build/unit-test suite, but live inference delivery remains unverified.

## Security and isolation

The data-access layer must authorize the active tenant/workspace before reading publications. SQL predicates must constrain both tenant and workspace, and the selected model must be matched exactly in application code. No cross-tenant or cross-workspace fallback is allowed. A missing model identity, missing publication store, or unavailable context must fail closed to ordinary inference without claiming that knowledge was delivered.

Publication records must be immutable and carry source artifact revision, independent reviewer identity, evidence references, verification timestamp, and target model ID. Rejection, supersession, or deletion must prevent future retrieval. Previously assembled prompts are ephemeral and must not be persisted as new evidence.

## Model weights

Context assembly does not alter model parameters. Hosted inference providers generally expose no customer-controlled weight update endpoint. Any future fine-tuning or adapter training remains separately opt-in, cost-gated, rights-cleared, independently evaluated, and reversible under ADR-0010. No paid training or provider fallback is permitted by this decision.
