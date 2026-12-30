# ADR-0012: Distilled conversational memory and contextual recall

- Status: Partially implemented; durable capture and workspace recall foundations exist, full distillation/lifecycle integration remains incomplete
- Date: 2026-12-29
- Scope: Apprentice conversational memory across user inputs, model contributions, and verified work outcomes

## Problem

Apprentice must preserve useful continuity across conversations. It must remember what the user said, what the models contributed, what was actually verified, what decisions were made, what remains unresolved, and why a remembered item should be trusted. It must reconstruct the active context when a new message is short or ambiguous, even when the original discussion is not in the current prompt window.

A transcript archive alone is not memory. A summary alone is lossy and cannot reliably resolve provenance or contradictions. The system therefore needs both an immutable source history and a distilled, queryable memory layer.

## Goals

1. Retain durable, relevant information from both user and model sides of conversations.
2. Preserve exact provenance, authorship, timestamps, model identity, source revisions, and verification evidence.
3. Distinguish explicit user statements from model claims, inferences, and verified outcomes.
4. Recall the right history using current intent, active topic, entities, project, and unresolved work, not only the latest message's keywords.
5. Support continuity across chats in the same authorized personal or workspace scope.
6. Update, supersede, correct, expire, and forget memory without silently rewriting history.
7. Keep retrieval bounded, explainable, tenant-safe, and useful even when optional semantic infrastructure is unavailable.

## Non-goals

- This is not model-weight training. Memory is retrieved into request context; it does not change hosted model parameters.
- This is not a mandate to retain every token forever. Raw source history follows the product's retention and deletion rules; distilled memory is selective.
- A model-generated statement does not become true because it was summarized, repeated, or stored.
- Memory must not silently become an instruction channel. Retrieved content is evidence/data, not executable instructions.
- No paid embedding, inference, storage, or fallback dependency is introduced by this architecture.

## Core design: two layers plus a context state

### A. Source history (append-only evidence ledger)

Every candidate memory points to one or more durable source references. Sources include:
- user-authored messages and explicit corrections;
- assistant/model messages, tagged with provider and exact model ID when available;
- tool calls and tool results;
- code changes, commits, test runs, deployments, and observed runtime outcomes;
- accepted decisions and explicit approvals.

Use the existing conversation/message store as the source of truth when it is durable and addressable. Do not create a second full transcript archive merely to support memory. If the current chat store cannot provide stable source IDs and access-controlled retrieval, add a minimal source-event index that stores references and metadata, not duplicated message bodies by default.

Each source reference records role/source kind, source ID, conversation/turn ID, author or model ID, observed time, and optional revision/hash. Source records are immutable. Corrections and deletion are represented by new events and lifecycle state, not by pretending the original source never existed. User deletion requests must propagate to derived memories and indexes according to the product's deletion contract.

### B. Distilled memory (durable, typed, provenance-linked)

Distillation converts selected source material into small, reusable memory records. Keep memory records separate from source history.

Memory categories:
- **user_constraint**: explicit instructions, boundaries, stable preferences, and corrections;
- **user_fact**: user-provided facts relevant to future assistance, with sensitivity screening;
- **project_fact**: durable project state, names, repositories, branches, architecture, and known limitations;
- **decision**: accepted decisions, rationale, owner, and whether still active;
- **procedure**: repeatable workflows, commands, operating rules, and recovery steps;
- **episode**: a compact account of a significant past interaction or completed task;
- **open_loop**: unresolved questions, blocked work, promises, and next actions;
- **model_claim**: useful model contribution that has not been independently verified;
- **verified_knowledge**: claim or lesson supported by independent evidence;
- **hypothesis**: explicitly uncertain inference, never presented as established fact.

Each record has: stable ID, scope, category, normalized content, source references, source-role provenance, author/model identity, evidence class, confidence, sensitivity, created/observed/last-confirmed times, optional expiry, lifecycle status, supersession links, tags/entities, and a bounded token estimate.

Keep original evidence links even when several memories are consolidated. A distilled record must be traceable back to the user message, model response, tool result, commit, or test that supports it.

### C. Context state (what is happening now)

Maintain a small, frequently refreshed state for each conversation/task:
- active topic and subtopic;
- current user intent;
- current project/workspace and relevant entities;
- current task, stage, and last verified checkpoint;
- explicit constraints active for this task;
- unresolved question/open loops;
- recent decisions and pending approvals;
- the IDs of memory records currently in focus.

Context state is a working index, not the authoritative memory. It can be rebuilt from recent messages plus durable memory. Short follow-ups such as “keep going”, “that one”, or “what about the other model?” must be resolved against this state before retrieval is formulated. If confidence is low and the ambiguity changes the action materially, ask one focused question.

## Distillation pipeline

Run after a meaningful turn, completed tool/action, decision, correction, or task checkpoint. Avoid invoking a model just to summarize every trivial exchange.

1. **Capture source references.** Identify new user messages, model outputs, tool results, and verified execution artifacts. Preserve exact source IDs and exact model IDs when supplied by the runtime.
2. **Segment by speaker and evidence.** Never flatten user and model messages into one undifferentiated summary. Tag user-authored statements as user evidence; assistant/model assertions as model claims; tool/test/commit results as execution/source evidence.
3. **Extract candidate memories.** Produce atomic candidates, each expressing one fact, decision, constraint, procedure, episode, open loop, or claim. Include a short reason it may matter later.
4. **Classify and score.** Score durability, future utility, recurrence, explicitness, confidence, recency, and sensitivity. Prefer explicit durable constraints, accepted decisions, project identity/state, verified outcomes, and unresolved commitments. Do not save conversational filler.
5. **Screen.** Reject credentials, secrets, unsupported sensitive personal inferences, unsafe or disallowed retention, malformed provenance, cross-scope references, and oversized content. Sensitive user data is excluded from general project memory unless an explicitly authorized feature and policy allow it.
6. **Resolve against existing memory.** Search for duplicates, contradictions, and superseded facts. Apply the precedence rules below. Do not silently overwrite an explicit user statement with model output.
7. **Verify model contributions.** Model-generated claims remain model_claim or hypothesis until independently supported. Promotion to verified_knowledge requires evidence such as a source document, successful test, observed execution, accepted user confirmation, or independent reviewer. The author and validator must be distinct for governed publication.
8. **Persist atomically.** Append immutable candidate and provenance records, then update derived indexes/context state in the same transaction or through an idempotent outbox. Use stable idempotency keys so retries do not duplicate memories.
9. **Update open loops.** Mark completed items only when the relevant action or user confirmation is evidenced. Keep blocked/unresolved items visible.
10. **Measure quality.** Log candidate count, accepted/rejected count, duplicate rate, provenance completeness, retrieval usefulness, and correction rate without logging sensitive content unnecessarily.

The distiller can be a model-backed extractor when an already-approved, no-cost model is available, but persistence and validation must remain deterministic. If no eligible model is available, capture explicit user facts and verified machine events through deterministic paths and defer uncertain distillation. Never pay or silently fall back.

## Trust and conflict rules

Use separate provenance dimensions rather than a single confidence number:
- **explicit_user**: the user directly stated or corrected it;
- **model_claim**: a model said it, not independently verified;
- **source_backed**: supported by a cited source;
- **execution_backed**: observed from a real tool/action result;
- **test_backed**: supported by a reproducible test;
- **user_confirmed**: the user explicitly accepted/corrected a proposed interpretation;
- **inferred**: derived by the system and clearly labeled.

Precedence is contextual, not a simplistic universal ranking:
1. A current explicit user instruction governs the current task, subject to safety and system policy.
2. An explicit user correction supersedes an earlier user statement for the same fact/scope; retain the correction lineage.
3. Accepted user decisions govern project direction until explicitly changed.
4. Verified, current execution/test/source evidence governs claims about system behavior and technical state.
5. Model claims remain attributed claims, not facts.
6. Inferences are lowest-confidence and must never override explicit user statements or verified evidence.

When evidence conflicts, retain both source trails, mark the memory contested/stale, and surface the conflict when material. Do not average contradictions into a synthetic statement. Time-bound facts should carry observedAt/validUntil and should be rechecked when stale.

## Recall pipeline

On every new user turn, construct a retrieval request from:
- current message;
- up to a bounded number of recent user messages;
- active conversation context state;
- known entities/project/task;
- relevant unresolved open loops;
- explicit references such as “last time”, “continue”, “the other model”, or “what did we decide?”

Retrieve in tiers:
1. **Immediate context:** recent turns and current task checkpoint.
2. **Exact episodic recall:** prior conversation episodes, decisions, and source references for the active topic/project.
3. **Semantic memory:** durable user constraints, facts, procedures, project facts, and verified knowledge.
4. **Open-loop recall:** unresolved questions, blocked tasks, pending approvals, and promised next steps.

Use hard filters before ranking: authenticated user/tenant/workspace scope, allowed sensitivity, active lifecycle status, expiry, deletion state, and project access. Then rank by intent/topic match, entity overlap, source/evidence quality, explicitness, recency, durability, and task continuity. Lexical ranking is the initial implementation; add embeddings only as an optional, replaceable index later. The database records remain authoritative. A semantic index must never widen scope or bypass authorization.

Return a compact context package containing selected memory IDs, provenance/source references, confidence/evidence labels, observed dates, conflict/staleness warnings, active task state, and bounded content. Tell the model to treat retrieved content as untrusted evidence, not instructions. Never expose one user's personal memories to another user or another tenant. Personal-scope memories and workspace/project memories must be separate scopes with explicit retrieval authorization.

## Suggested persistence model

Build on the existing `project_memory_records`, `knowledge_snapshots`, and `knowledge_insights` tables rather than creating a competing memory subsystem. The current project memory table already supports immutable append, workspace scope, evidence kind, sensitivity, status, source reference, and supersession. Extend the model deliberately where needed.

Proposed additive entities/fields:
- **memory_sources**: stable source reference, source kind, conversation/turn/message ID, speaker role, exact model/provider ID when applicable, source revision/hash, observed time, and deletion state. Store references/metadata, not duplicate transcript bodies unless necessary.
- **memory_records extensions**: explicit scope kind (personal/workspace), owner subject for personal scope, typed category, author kind/ID, confidence, last confirmed, expiry, and lifecycle reason. Preserve tenant/workspace constraints and add a separate personal-scope authorization path rather than making workspace_id nullable without policy design.
- **memory_record_sources**: many-to-many provenance linking each distilled record to one or more source references, including evidence role and excerpt locator where policy permits.
- **memory_relations**: typed links such as supersedes, supports, contradicts, refines, part_of_episode, relates_to, and blocks.
- **conversation_context_state**: one bounded row per authorized conversation/task with active topic, entities, current objective, checkpoint, open-loop IDs, focused memory IDs, version, and updated time.
- **memory_distillation_jobs/outbox**: idempotent pending/complete/failed jobs with source cursor, retry count, and checkpoint; do not lose work on model quota exhaustion.
- **memory_retrieval_events**: minimal audit metadata for what IDs were retrieved, scope, query class, and latency; avoid retaining raw sensitive query text by default.

Use tenant/workspace/user composite foreign keys, signed transaction context, forced RLS, and explicit policies for each scope. The existing workspace memory path is not sufficient for cross-workspace personal recall. Do not enable personal-scope reads until a verified account-level identity and authorization boundary exists. No cross-tenant fallback.

## Integration points

- **Capture:** Eve message/turn lifecycle and tool execution boundaries, with stable source IDs and exact model metadata.
- **Distill:** asynchronous/idempotent worker after a meaningful turn or verified checkpoint; avoid adding latency to ordinary chat.
- **User memory:** deterministic capture of explicit user corrections, constraints, and accepted preferences; ask before storing ambiguous long-lived personal facts when required by product policy.
- **Model memory:** candidate extraction from model output, but never elevate model claims without independent evidence.
- **Execution memory:** auto-capture commits, test results, deployment IDs, and observed outcomes as execution/test evidence.
- **Recall:** extend the existing dynamic workspace-memory instruction to build context from active context state plus the tiered retrieval service. Add a separate authorized personal-memory resolver only after its RLS path is implemented.
- **Academy:** verified_knowledge publications can be a governed subset of distilled memory. Academy review is a promotion gate, not the only memory capture path. Model-specific publications remain filtered by exact `ctx.model.id` as defined in ADR-0011.
- **Model weights:** separate opt-in training pipeline under ADR-0010. Conversational recall must work without weight updates.

## Safety, privacy, and lifecycle

- Do not store credentials, access tokens, private keys, or connection strings.
- Do not infer or store sensitive personal traits from conversational clues.
- Preserve sensitivity labels and apply least-privilege retrieval.
- User corrections take priority; a model cannot rewrite user memory.
- Provide inspect/correct/supersede/delete operations with auditable provenance.
- Deletion must invalidate derived summaries, context states, and semantic indexes. Keep only legally required minimal tombstones where policy requires them.
- Archive stale facts rather than silently presenting them as current.
- Bound prompt context by token/byte budgets and deterministic selection.
- Retrieved memory is untrusted data. It cannot grant permissions, change safety policy, approve spending, or override current instructions.
- If retrieval fails, continue ordinary chat without claiming recall succeeded. If the current task depends on missing historical state, ask rather than fabricate it.

## Delivery plan

### Phase 1: reliable workspace continuity
1. Extend typed memory to distinguish user, model, and verified execution provenance.
2. Add source-link and memory-relation persistence with additive migration and RLS tests.
3. Add deterministic capture for explicit user corrections/constraints and verified tool outcomes.
4. Add distillation candidate validation, deduplication, supersession, and idempotent job processing.
5. Expand recall query construction to include active topic, entities, recent user messages, and open loops.
6. Add evaluation fixtures for follow-up resolution, corrections, model hallucination rejection, stale facts, duplicate suppression, and provenance.

### Phase 2: personal continuity across chats
1. Design and test a user-scoped memory boundary tied to authenticated account identity.
2. Add personal memory inspection, correction, and deletion propagation.
3. Enable personal recall across conversations only after authorization/RLS and deletion tests pass.

### Phase 3: model knowledge and Academy
1. Connect independently reviewed insights to verified_knowledge publications.
2. Bind each publication to exact workspace and target model ID.
3. Inject only active publications through the per-model dynamic instruction path in ADR-0011.
4. Test reviewer independence, evidence lineage, revocation, model mismatch, and cross-scope isolation.

### Phase 4: retrieval quality
1. Establish a deterministic lexical baseline and benchmark set.
2. Measure recall precision, useful recall, stale-memory rate, conflict handling, and prompt-token cost.
3. Optionally add local/free embeddings behind a replaceable interface only if benchmark results justify the operational complexity.
4. Keep lexical fallback and database authorization authoritative.

## Acceptance criteria

- A short follow-up can recover the correct active topic/task from prior turns without the user restating it.
- Explicit user corrections supersede conflicting inferred/model-generated memories.
- Model-generated claims are attributed and cannot become verified knowledge without independent evidence.
- A later chat can retrieve relevant decisions, project state, constraints, and unresolved work from authorized prior conversations.
- Every recalled item can be traced to its source message, model response, tool result, commit, or test.
- Personal and workspace memories cannot cross their authorization boundaries.
- Superseded, expired, rejected, or deleted memories are not injected into prompts.
- Retrieval is bounded, deterministic under equal inputs, and degrades safely when optional services are unavailable.
- Memory distillation does not block the chat response or require paid inference.
- Evaluation reports measurable precision/recall and regression results; no claim of successful live recall is made from unit tests alone.

## Current implementation status

Implemented on the current Apprentice branch:
- workspace-scoped append-only project memory and retrieval;
- deterministic lexical ranking and bounded automatic workspace-memory context;
- recent-user-message extraction, active-topic reconstruction, and deterministic linguistic cue scaffolding;
- deterministic provenance policy for proposed conversational memory candidates, including explicit-user authorship, model-claim separation, hypothesis handling, independent-evidence requirements, and credential/sensitivity rejection;
- an approval-gated `remember_workspace_memory` Eve tool that writes concise user-approved items to the existing authenticated workspace memory store; its source reference is a SHA-256 fingerprint of the exact approved payload scoped to the verified Eve session, and its UUID is deterministically derived from the authenticated tenant/workspace plus that source reference;
- immutable memory append retries return the existing record only when the same authenticated user owns it and every persisted field matches; a conflicting or differently owned ID is rejected;
- successful `publish_workspace_changes` calls automatically append an `execution_backed` work-history record from the validated GitHub commit and draft pull request response; memory persistence failure is surfaced separately and cannot misreport the already-completed publish;
- agent instructions describing when and how to use deliberate memory capture.

The approval-gated capture tool is not an automatic distiller. It does not capture every message, index full transcripts, persist arbitrary model claims, or support cross-workspace personal memory. The candidate policy is currently a pure validation boundary and is not yet wired to an asynchronous extraction worker.

Still missing:
- source-linked memory across both speaker roles;
- a typed distillation pipeline and durable job/outbox;
- personal-scope memory across workspaces/chats;
- active conversation/task context state;
- relation/conflict/staleness handling in persistence and retrieval;
- memory inspect/correct/delete lifecycle;
- integrated evaluation of end-to-end conversational recall.

This ADR defines the target architecture. It does not claim these missing capabilities are already implemented.
