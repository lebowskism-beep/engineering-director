# Post-FWRC Platform Evolution

- Status: Strategic roadmap, not current release scope
- Created: 2026-12-24
- Applies after: Formal FWRC acceptance and its release-readiness decision
- Governing rule: evolve the proven product incrementally; do not destabilize the release baseline with a speculative rewrite.

## Purpose

FWRC establishes a dependable, secure, free-by-default engineering workflow. The next phase should make Engineering Director (ED) easier to extend, operate, recover, audit, and improve as providers, clients, workloads, and specialist capabilities change.

"Future-proof" does not mean predicting every future feature or adding abstractions everywhere. It means keeping change local, contracts explicit, data portable, security enforceable, operations observable, and upgrades reversible.

This roadmap is deliberately separate from the FWRC acceptance checklist. A post-FWRC item is not a reason to delay the current release, and a successful build is not evidence that a post-FWRC capability is complete.

## Non-negotiable invariants

These remain true across every post-release phase:

1. **Security is server-enforced.** Models, agents, client state, repository content, and tool output are untrusted. They cannot grant themselves permissions, identities, secrets, or approval authority.
2. **Tenant isolation is structural.** Tenant/workspace identity, membership, resource ownership, and worker authority are checked at the database boundary, not inferred from UI state or caller-supplied labels.
3. **Free-by-default remains real.** Free/local operation must remain a supported first-class path. Paid routing requires a verifiable active entitlement and must never silently fall back to a metered provider. Starting a new paid service, incurring a new charge, or exceeding a quota remains separately gated.
4. **Durable work is recoverable.** Every side effect has an owner, idempotency strategy, bounded lease, cancellation behavior, observable state, and reconciliation path.
5. **Evidence is not self-certified.** Model claims, agent consensus, and generated summaries are not substitutes for independent tests, provider evidence, or human acceptance where required.
6. **Compatibility is intentional.** API, database, event, provider, and client changes have explicit compatibility and migration policies.
7. **Rollback is designed before promotion.** Code, schema, provider, model, and configuration changes have a tested rollback or a documented irreversible boundary.
8. **Privacy and data rights follow the data.** Tenant separation, retention, deletion, provenance, and sensitivity rules apply to logs, memory, artifacts, evaluations, and derived datasets.

## Target architecture

### 1. Stable domain contracts

Keep core concepts independent of specific vendors and UI frameworks:

- Tenant, membership, workspace, repository, session, task, orchestration, approval, operation, artifact, and audit event.
- Task contracts with role, capability requirements, privacy class, billing class, budget, deadline, cancellation, and acceptance criteria.
- Execution contracts for create, inspect, transfer, run, cancel, checkpoint, restore, and destroy.
- Model contracts for capability, context limits, tool support, privacy compatibility, billing class, availability, and failure semantics.
- Versioned event and API payloads with explicit compatibility rules.

Use adapters at integration edges. Do not introduce a generic abstraction until at least two real implementations or a concrete portability requirement justify it. Preserve vendor-native features behind adapters when they are materially useful; portability must not erase required security controls.

### 2. Database and identity boundary

Make the database authorization model the authoritative isolation boundary:

- Complete migration of protected application callsites from legacy transactions to signed-context transaction runners.
- Prove subject/bootstrap discovery separately from tenant-scoped access.
- Use a runtime database role that cannot own protected tables, bypass RLS, assume privileged roles, or access signing keys.
- Keep signing-key ownership and verification separate from the application runtime; pin SECURITY DEFINER search paths and minimize grants.
- Require forced RLS policies and negative cross-tenant tests for every protected table.
- Give background workers a distinct authenticated service identity. Bind tenant, workspace, task, worker, lease token, fencing generation, and expiry in the same transaction that authorizes a claim or result publication.
- Keep user, worker, bootstrap, and maintenance identities distinct. A lease-owner string is not worker authentication.
- Treat migrations as versioned deployment artifacts with expand/contract sequencing, compatibility checks, backups, and rollback or forward-repair plans.

**Exit evidence:** disposable-Postgres adversarial tests, Neon Preview verifier/key-owner proof, restricted-role grants audit, protected-callsite inventory, and cross-tenant denial tests. Do not enable production RLS or alter production roles as part of exploratory work.

### 3. Durable workflow and execution plane

Evolve the current durable task and operation foundations into a recoverable execution system:

- Define explicit task state transitions and terminal-state semantics.
- Add a transactional outbox for events that must be published after a database commit; consumers must be idempotent.
- Separate scheduling, assignment, execution, validation, and result publication.
- Use lease tokens plus monotonically increasing fencing generations. Reject stale workers at the database boundary.
- Support bounded retries, backoff, dead-letter/quarantine handling, cancellation, heartbeat expiry, orphan cleanup, and replay-safe result publication.
- Make process restart, duplicate delivery, partial provider failure, and lost acknowledgement normal test cases.
- Keep long-running execution outside request lifetimes. API handlers enqueue and observe; workers claim and execute under their own identity.
- Add explicit concurrency and resource budgets at tenant, workspace, task, and provider levels.

Execution providers remain replaceable adapters. Each provider must pass a shared conformance suite covering isolation, filesystem boundaries, egress policy, secrets, cancellation, timeout, interruption, resume, cleanup, and tenant ownership. A provider is not eligible for customer workloads based only on unit tests or vendor documentation.

Start with the smallest reliable worker path. Do not enable generic autonomous repository writes until task-scoped authorization, worktree isolation, path limits, cancellation, independent acceptance tests, and recovery are all proven.

### 4. Specialist system and Agent Market

Move from a registry/auction foundation toward measured specialist execution only when the worker plane is safe:

1. Keep specialist profiles declarative and versioned: role, capabilities, tool permissions, privacy compatibility, billing class, resource limits, and acceptance contract.
2. Route only to candidates that satisfy every hard requirement. Scores cannot override capability, privacy, billing, authorization, or budget filters.
3. Execute one specialist per task initially. Add teams only after dependency-aware decomposition, write-conflict controls, bounded fan-out, and independent review work.
4. Persist structured results and evidence, not unbounded prompts or private task payloads as telemetry.
5. Update reputation only from independently verified outcomes: tests, review findings, acceptance results, cost, latency, retries, and user acceptance where available.
6. Calibrate routing offline against frozen, representative benchmarks. Version score weights and retain deterministic fallback.
7. Ensure fallback obeys the same free/paid, privacy, budget, and capability constraints as the primary route.

Analysis-only specialists must remain labelled analysis-only. Do not map a role to a coding or test-execution capability until the corresponding tools and independent verification exist.

### 5. Model and provider portability

Maintain an application-owned model catalogue and routing policy:

- Model identifiers are not capabilities. Describe tool calling, structured output, vision, context window, streaming, cancellation, and other required features explicitly.
- Keep provider credentials server-side and isolated by provider.
- Normalize provider errors without erasing retryability, quota exhaustion, authentication failure, or policy denial.
- Test tool calls, streaming, cancellation, context limits, compaction, structured output, and failure behavior for every enabled provider/model combination.
- Do not silently switch privacy class, data residency, billing class, or provider on failure.
- Resolve paid entitlement through a trusted billing/subscription source. An API key, model name, UI flag, or environment toggle alone is not entitlement evidence.
- Record the selected provider/model and policy decision in bounded audit metadata without storing secrets or unnecessary prompt content.
- Keep a stable default route and a tested rollback path for model catalogue and routing changes.

Local model support should be capability-probed rather than assumed from a model label. A missing local vision or tool capability must produce a clear unsupported result, not an invisible hosted fallback.

### 6. Data, memory, artifacts, and search

Treat data as a lifecycle, not a collection of tables:

- Define ownership, sensitivity, retention, deletion, export, and backup semantics for each durable data class.
- Preserve immutable provenance for source files, repository commits, generated diffs, task results, evaluations, and learning artifacts.
- Keep Postgres authoritative for ownership and metadata; object storage holds bytes with checksums and verified references.
- Add storage-provider conformance tests for upload, read-back, integrity, versioning, deletion, interrupted transfer, and orphan reconciliation.
- Make backup/restore tenant-aware and verify restoration with checksums and referential-integrity checks.
- Begin with measured lexical retrieval. Add vector or semantic retrieval only when representative evaluations demonstrate a material gap and its privacy, deletion, and cost model is understood.
- Keep derived memory linked to source evidence. Corrections and deletions must propagate to derived artifacts where required.

### 7. Observability and operations

Build an operator-grade control plane without collecting excessive user content:

- Correlate request, session, orchestration, task, operation, worker, provider, and artifact identifiers.
- Emit structured logs, metrics, traces, and audit events with bounded cardinality and redaction.
- Measure queue age, lease churn, retry rate, cancellation latency, execution duration, provider errors, quota consumption, storage integrity failures, and recovery backlog.
- Add service health and readiness checks that distinguish dependency outage from application failure.
- Define SLOs only after collecting baseline measurements; do not invent targets without workload evidence.
- Provide operator workflows for pause/resume, quarantine, retry, reconcile, backup/restore, credential rotation, and incident export.
- Keep diagnostic access least-privileged and tenant-aware. Never expose secrets or cross-tenant payloads in support tooling.

### 8. Client and integration evolution

Keep browser and Android clients as consumers of stable authenticated contracts:

- Version API and event payloads; support a bounded compatibility window for client upgrades.
- Maintain reliable reconnect, session restoration, pagination, offline/error states, and accessible approval flows.
- Keep Android permissions minimal and verify the merged manifest in CI.
- Preserve private distribution, protected signing, verified App Links, artifact provenance, recipient controls, update, and revocation procedures.
- Support Windows, Linux, and Android as currently declared. Do not add macOS support unless the product scope is deliberately revised.
- Treat Unreal and Godot integrations as optional adapters. Build them only when a concrete workflow and measurable demand justify their maintenance cost.
- Keep voice and other experimental modalities isolated and disabled by default until privacy, reliability, and maintenance costs are demonstrated.

### 9. Governed learning and improvement

Use the Recursive Intelligence Engine as a controlled improvement pipeline, not self-modification:

- Preserve immutable, checksummed source snapshots and evidence lineage.
- Separate observed facts, user decisions, test evidence, external sources, inference, and generated hypotheses.
- Evaluate candidate workflow, prompt, specialist, routing, or model changes against frozen held-out cases.
- Prevent train/evaluation/test leakage and repeated derived claims from self-confirming.
- Keep model adaptation local/free by default where feasible. Paid APIs, GPUs, cloud training, and quota increases remain gated by explicit cost approval.
- Require independent evaluation, staged rollout, monitoring, and rollback for promoted changes.
- Never let learning alter security policy, privacy rules, billing controls, permissions, or approval requirements autonomously.

### 10. Dependency and upgrade strategy

Reduce upgrade risk through repeatable engineering practice:

- Pin runtime, package manager, framework, Eve SDK, native toolchain, and critical provider adapter versions.
- Maintain a dependency inventory, license review, vulnerability review, and supported-version matrix.
- Run compatibility tests before framework, database, provider, or native toolchain upgrades.
- Prefer incremental upgrades with a known-good baseline over broad dependency refreshes.
- Maintain reproducible builds and artifact checksums/provenance.
- Track upstream deprecations and security advisories for critical dependencies.
- Keep architecture decision records current when a decision is superseded; do not silently rewrite historical decisions.

## Sequenced post-FWRC program

The phases below are ordered by dependency and risk, not by calendar promise. Each phase has its own acceptance decision and can be paused without invalidating the released product.

### Phase A: Operational hardening

- Finish least-privilege database roles, signed context verification, RLS coverage, and protected-callsite migration.
- Establish worker service identity and transactional fencing.
- Complete object-storage live conformance and backup/restore drills.
- Add operational dashboards, redacted diagnostics, incident and recovery runbooks.
- Prove migrations and rollback/forward-repair procedures on disposable and Preview environments.

**Exit:** independent security review accepts the database and worker boundaries; restore and recovery drills pass; no unresolved critical isolation finding.

### Phase B: Reliable execution engine

- Add outbox delivery, idempotent consumers, task result contracts, and independent acceptance verification.
- Implement one safe worker adapter with bounded task-scoped repository access.
- Test cancellation, duplicate delivery, process kill, lease expiry, stale worker publication, provider outage, and orphan cleanup.
- Keep execution diffs reviewable and preserve human approval for consequential changes.

**Exit:** replayable end-to-end task lifecycle passes fault-injection tests; no stale or duplicate side effect escapes fencing and idempotency controls.

### Phase C: Specialist capability growth

- Add real execution capabilities to specialists one at a time.
- Integrate Agent Market with durable scheduling only after specialist execution and acceptance verification exist.
- Establish independently verified outcome records and offline routing benchmarks.
- Add bounded multi-agent teams only when single-agent performance and conflict controls are measured.

**Exit:** each advertised specialist capability has executable contract tests and verified outcome evidence; market selection cannot bypass policy.

### Phase D: Portability and scale

- Add a second execution or storage provider only when a real requirement justifies it.
- Run the same conformance suite against each provider.
- Add measured capacity planning, queue partitioning, backpressure, tenant fairness, and resource isolation.
- Introduce semantic retrieval only if lexical retrieval benchmarks show a material need.
- Add additional client/integration surfaces only behind stable API/event contracts.

**Exit:** provider replacement and workload growth do not weaken security, recovery, privacy, or free-tier behavior.

### Phase E: Governed intelligence

- Build reproducible experience snapshots and evidence-linked synthesis.
- Evaluate improvements to plans, debugging methods, specialist profiles, and routing on held-out engineering tasks.
- Curate training datasets with provenance, rights, sensitivity, and deletion lineage.
- Explore local LoRA/QLoRA or distillation only when a measurable use case and verified non-billable compute exist.
- Promote candidates through independent evaluation and staged rollback-capable rollout.

**Exit:** measured improvement over a stable baseline without regression in safety, correctness, privacy, or cost constraints.

## Engineering rules for this roadmap

- No broad rewrite solely to make the architecture look cleaner.
- No speculative abstraction without a second implementation or concrete change pressure.
- No production schema, RLS, role, credential, or deployment change as part of exploratory post-FWRC work.
- No paid provider, infrastructure, training, or quota use without the required explicit cost authorization.
- No customer workload on an execution provider before conformance and recovery acceptance.
- No automatic merging, production deployment, destructive data operation, or permission expansion by an agent.
- Preserve a known-good release branch and use small, reversible changes.
- Every milestone must name its evidence, limitations, rollback, and owner.
- Update this roadmap when evidence changes priorities; keep ADRs as decision records, not marketing promises.

## Success definition

ED is future-ready when a new model, execution provider, storage backend, specialist, client, or workflow can be introduced through a bounded contract and conformance suite without weakening tenant isolation, privacy, recovery, auditability, or free-by-default operation.

The goal is not maximum feature count. It is controlled change with evidence.
