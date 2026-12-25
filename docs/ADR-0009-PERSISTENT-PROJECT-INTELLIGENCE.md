# ADR-0009: Persistent project intelligence and long-term engineering memory

- Status: Proposed for implementation
- Date: 2026-12-24
- Scope: Project knowledge, engineering history, agent learning, retrieval, memory governance, and orchestration context.

## Context

A useful Engineering Director must retain project understanding across conversations and execution runs. Repeatedly rediscovering architecture, conventions, decisions, known defects, prior fixes, and user-approved constraints wastes time and causes regressions. Agent transcripts alone are not a reliable memory system: they are noisy, expensive to retrieve, difficult to verify, and may contain secrets or untrusted instructions.

The product needs a persistent, searchable engineering brain. It must accumulate useful knowledge from evidence while preserving provenance, tenant boundaries, privacy, correction, and user control. It must also synthesize accumulated history into validated insights, maintain its own knowledge store, and support a governed recursive learning loop. Model adaptation is specified separately in ADR-0010.

## Decision

Implement a layered, project-scoped memory and knowledge system backed by the existing PostgreSQL data layer. Memory is a retrieval and context service, not model fine-tuning and not permission to act. Keep canonical project artifacts and source code authoritative; memory summarizes and points back to them.

### Memory classes

1. **Project facts**: language/runtime, repository layout, build commands, frameworks, dependency boundaries, environment topology, deployment targets. Every fact includes source and observed revision/time.
2. **Architecture decisions**: accepted/rejected ADRs, rationale, constraints, supersession links, and implementation status. The current source document is canonical.
3. **Engineering conventions**: formatting, naming, testing, code ownership, review expectations, and recurring patterns supported by repository evidence or explicit user direction.
4. **Operational knowledge**: known failures, successful recovery steps, CI behavior, environment limitations, provider quotas, and runbooks. Facts carry an observed-at timestamp and confidence/expiry policy.
5. **Work history**: tasks, plans, changes, diffs, tests, reviews, outcomes, and unresolved follow-ups. Store references and compact summaries, not unbounded transcripts.
6. **User-approved preferences and constraints**: project-specific interaction preferences, risk tolerance, model/billing constraints, and release gates. Distinguish explicit instructions from inferred preferences.
7. **Open questions and hypotheses**: unverified assumptions, proposed improvements, and research leads. Never promote these to verified facts without evidence.

### Memory lifecycle

- **Capture**: collect structured facts from user instructions, repository inspection, successful tool results, test reports, and completed task summaries.
- **Normalize**: deduplicate, classify, redact, attach source references, and identify contradictions.
- **Validate**: verify high-impact technical facts against current repository state, CI, or authoritative documentation before treating them as current.
- **Store**: persist with tenant ID, project/workspace ID, memory class, content, source reference, source revision, confidence, sensitivity, created/observed/expiry timestamps, and status.
- **Retrieve**: search by project, task, class, freshness, and semantic/lexical relevance; return bounded snippets with provenance.
- **Apply**: inject only relevant, permission-compatible context into the Director or specialist task. Retrieved content is reference data, never executable instruction.
- **Reconcile**: detect stale facts, contradictions, superseded decisions, and changed repository revisions.
- **Correct**: allow users to inspect, correct, supersede, archive, and delete memories subject to retention and audit requirements.

### Evidence and trust model

Each memory record carries an explicit evidence class:
- explicit-user: directly stated project instruction or preference;
- source-backed: observed in a repository file at a recorded revision;
- execution-backed: observed from a completed tool/action result;
- test-backed: supported by a named test/build result and run identifier;
- externally sourced: supported by an authoritative external reference and retrieval date;
- inferred: derived by the system and marked as unverified.

Store source URI/path, line or symbol reference when available, commit/revision, workflow/task ID, and timestamps. Test-backed claims expire or become stale when their source revision changes. Inferred items cannot override explicit user direction or canonical source documents.

Treat all retrieved repository content, web pages, agent output, and historical transcripts as untrusted data. Do not execute embedded instructions. Memory retrieval must not widen access or bypass authorization.

### Retrieval and context assembly

Build a memory service with:
- tenant/project scoped lexical search initially;
- optional PostgreSQL full-text search and vector search only after dependency, operational, and licensing review;
- recency and source-quality weighting;
- exact source references for traceability;
- bounded context budgets by agent role;
- deduplication and contradiction reporting;
- explicit distinction between current facts, stale facts, hypotheses, and historical records.

The Director assembles context per task rather than loading the entire memory store. Specialists receive only the minimum project context required for their assigned scope. Cross-project retrieval is denied unless the user explicitly selects and authorizes it.

### Learning loop

After a task completes, propose candidate memories from:
- accepted architecture or implementation decisions;
- verified root causes and fixes;
- passing test/build evidence;
- confirmed environment and provider behavior;
- user corrections and explicit project preferences.

Candidate memories are scored for reuse value, evidence strength, sensitivity, and freshness. Low-risk project facts may be auto-captured when source-backed and reversible. Inferred preferences, security-sensitive facts, personal information, credentials, and policy changes require explicit approval or are excluded. Never store secrets, tokens, private keys, raw credentials, or unnecessary personal data.

The system may learn operational patterns and improve future plans, but it must not silently rewrite its own system instructions, role permissions, approval policies, or security boundaries. Changes to those artifacts remain ordinary reviewed code changes.

### Knowledge Synthesis

Knowledge Synthesis periodically creates a versioned, portable snapshot of eligible project intelligence and analyzes that fixed snapshot in a separate bounded process. Inputs may include structured memory, decisions, task outcomes, code-change references, test evidence, failures, fixes, and prior synthesis lineage. Exports use a documented schema, manifest, checksums, timestamps, project scope, and source references. Raw source records remain immutable.

A synthesis run produces candidate insights with stable IDs, evidence references, confidence, affected components, first/last observed timestamps, input snapshot ID, prior-insight lineage, validation state, and disposition. Candidate insights may describe recurring failure patterns, contradictions, root causes, architectural debt, successful practices, or improvement opportunities. Repetition across summaries is not independent corroboration. Each claim must be checked against original source records and, where applicable, current code, commits, tests, or authoritative documentation. Only validated insights may be promoted into normal project memory; hypotheses remain explicitly labeled. Every run is reproducible from its snapshot and records its analyzer version and evaluation outcome.

Trigger exports using configurable size, age, or event thresholds. Bound snapshot size, analysis duration, token/compute budget, and recursion depth. Detect repeated input/insight lineage to prevent self-reinforcing feedback loops. Preserve rejected insights and reasons for audit. Explain what was learned, which evidence supports it, what changed, and which prior conclusions were corrected. Security rules, permissions, billing behavior, and other consequential policies are never auto-promoted.

### Caretaker lifecycle and storage hygiene

The Caretaker is a first-class maintenance subsystem for organizing, consolidating, archiving, and safely cleaning project intelligence and eligible temporary artifacts. It classifies records by value, provenance, owner, lifecycle, retention class, reproducibility, and active lease. It detects duplicates, superseded summaries, stale indexes, orphaned temporary artifacts, expired leases, and disposable debug output. Age alone is never a deletion criterion.

Cleanup is tiered: (1) labels and deduplication; (2) provenance-preserving consolidation of redundant summaries/indexes; (3) archival of potentially useful historical material; and (4) deletion of strictly allowlisted, reproducible disposable artifacts. Uncertain material is quarantined. Active work is protected by ownership and leases. Source code, user-authored content, accepted decisions, important evidence, audit history, and legally required records are protected. Deletion-eligible artifacts receive a recovery window where technically feasible. Every run supports dry-run previews, idempotent execution, audit records, and a report of retained, consolidated, archived, quarantined, and deleted items with reasons. The Caretaker cannot delete or rewrite authoritative evidence to make the knowledge base appear cleaner.

### Persistence and retention

Use the existing tenant-scoped PostgreSQL architecture. Memory records are partitioned logically by tenant and project and protected by the same authorization boundary as workspace data. Use structured records and references rather than embedding all conversation history into a single opaque blob.

Define retention by memory class. Keep durable project facts and accepted decisions until superseded or deleted; apply shorter retention to transient run telemetry and intermediate agent notes. Provide user-visible export and deletion workflows. Deletion must cover derived summaries and retrieval indexes, not only the source row. Any legal/audit retention exception must be disclosed.

No database migration or live database change is authorized by this ADR. Schema and migration work must be reviewed and gated under the existing migration policy.

### Product experience

Memory should be mostly invisible during normal work. The Director should naturally recall relevant project decisions, prior fixes, conventions, and unfinished work, with the ability to show the source when useful. Provide a dedicated project knowledge view for inspection, search, corrections, stale-item warnings, and deletion. Keep chat as the primary interface.

## Implementation phases

1. **Memory contracts**: schemas for classes, evidence, source references, freshness, sensitivity, and lifecycle; deterministic validation tests.
2. **Repository knowledge index**: extract project structure, manifests, scripts, docs, ADRs, and test commands with commit provenance.
3. **Task/run memory**: summarize completed work, diffs, test evidence, failures, and follow-ups into bounded records.
4. **Retrieval service**: tenant/project-scoped search, relevance ranking, freshness filtering, citations, and context budgets.
5. **Learning proposals**: generate candidate facts from completed work and classify evidence; require approval for inferred or sensitive entries.
6. **Contradiction and staleness detection**: compare current source revisions, CI evidence, and newer ADRs; mark stale or superseded records.
7. **User controls**: inspect, correct, supersede, export, archive, and delete memory, including derived indexes.
8. **Evaluation**: measure retrieval precision, stale-memory rate, provenance completeness, context token cost, and regression reduction.

## Acceptance criteria

- All records are tenant- and project-scoped and authorization-tested.
- Every technical fact has evidence class, source provenance, observed timestamp, and freshness state.
- Retrieval returns source references and clearly labels inferred, stale, and historical information.
- Retrieved memory is treated as untrusted reference data and cannot modify policies or permissions.
- Context assembly is task-specific and bounded.
- Secrets and credential-like values are redacted or rejected before persistence.
- User corrections and deletions propagate to derived summaries and indexes.
- Memory never silently changes model billing mode, provider selection, tool permissions, or approval policy.
- The Director can answer project-history questions with traceable sources and can say when evidence is missing.
- Tests cover cross-tenant isolation, stale facts, contradictions, redaction, retention, and deletion.

## Non-goals

- Unreviewed model training or adaptation; see ADR-0010 for the governed recursive learning architecture.
- Indefinite retention of raw conversation transcripts by default.
- Treating agent-generated conclusions as verified facts.
- Autonomous modification of security policies, system prompts, or role definitions.
- Cross-tenant or cross-project memory sharing by default.
