# ADR-0008: Multi-agent orchestration and specialist execution

- Status: Partially implemented, not production-integrated
- Date: 2026-12-24
- Scope: Engineering Director's primary agent, Eve subagents, model routing, task execution, workspace changes, and approval boundaries.

## Context

Engineering Director currently has an Eve-based primary agent and a small number of fixed-role subagents (Architect and QA Reviewer). These are useful building blocks, but they do not yet provide a durable engineering team: there is no unified task graph, role registry, policy-aware model assignment, conflict-aware parallel execution, or complete orchestration lifecycle.

The product must coordinate complex work without turning specialist agents into independent authorities. The Director remains accountable for the plan and final result. The orchestrator manages execution. Specialists perform bounded work.

## Decision

Build orchestration as an application-owned domain layer over the existing Eve runtime. Keep Eve as the current agent/session execution adapter, not the owner of business policy or the only possible orchestration implementation. Do not introduce a second agent framework.

### Logical layers

1. **Director**: interprets user intent, creates the plan, chooses specialists, resolves findings, and communicates the outcome.
2. **Orchestrator**: persists task graphs, validates dependencies and policies, schedules work, manages concurrency, cancellation, retries, and result aggregation.
3. **Specialist agents**: execute bounded research, architecture, implementation, refactoring, debugging, testing, security, documentation, and review tasks.
4. **Provider/model router**: selects a model compatible with task capabilities, billing policy, privacy policy, availability, and user preference.
5. **Execution adapters**: Eve subagent runtime for reasoning and the existing isolated OpenCode runtime for approved code changes.

### Initial specialist registry

- Architect: system boundaries, interfaces, migration plans, design risks.
- Researcher: repository and documentation research, dependency/license review, external evidence.
- Developer: scoped implementation in an isolated workspace.
- Refactoring specialist: maintainability, duplication, module boundaries, behavior-preserving changes.
- Debugger: reproduction, root-cause analysis, minimal fix.
- Test engineer: test strategy, test implementation, regression validation.
- Security engineer: threat modeling, secret exposure, dependency and authorization review.
- Independent reviewer: adversarial review of plans and diffs; must not review its own changes as the sole reviewer.
- Release engineer: build and release evidence, readiness checklist; no authority to deploy.

Roles are versioned configuration, not hard-coded model identities. Each role declares its purpose, permitted tools, required capabilities, output schema, workspace access, and approval requirements. Model assignments remain replaceable and policy constrained.

### Task graph and lifecycle

Represent an orchestration as a durable directed acyclic graph (DAG). Each task has a stable ID, orchestration ID, role, bounded objective, acceptance criteria, input references, dependency IDs, assigned provider/model, workspace revision, status, attempt count, timestamps, cancellation state, and structured result.

Lifecycle states: queued, ready, running, waiting-for-approval, succeeded, failed, blocked, cancelled, and timed-out. State transitions are validated and persisted. Terminal states are immutable except through an explicit retry/new attempt.

The scheduler may run independent tasks concurrently subject to configurable limits. A task becomes ready only when all dependencies have succeeded. Failed or cancelled dependencies block downstream tasks unless the Director explicitly revises the plan. Retry is bounded, idempotency-keyed, and limited to retryable failures.

Agent-to-agent coordination occurs through task inputs, typed findings, and durable events, not unrestricted direct access to another agent's private context. All outputs are untrusted until validated by the orchestrator and Director.

### Workspace and change isolation

- Read-only analysis tasks receive immutable repository/workspace revisions.
- Write tasks receive isolated workspaces or branches with explicit file scope.
- Two write tasks must not mutate the same workspace concurrently unless a conflict-aware merge stage serializes and validates the result.
- Subagents cannot commit, push, merge, deploy, alter credentials, execute production migrations, or widen their permissions.
- Code changes are returned as bounded diffs tied to source revision and task provenance.
- The Director validates paths, provenance, policy, tests, and review findings before proposing application of changes.
- Existing OpenCode sandbox isolation and credential-brokering rules remain mandatory for coding execution.

### Model and billing policy

Every task declares required capabilities (text, vision, tools, coding, context size), billing class, privacy constraints, and latency/quality preference. Model selection must satisfy all constraints. Free-only mode is a hard constraint: no paid fallback, no hidden provider substitution, and no retry against a metered route. Provider quota exhaustion yields a visible blocked/deferred result or a compatible free provider, if policy allows.

Provider-specific model selection is independent of agent role. The role describes what work is needed; the router chooses a suitable available model. Record model/provider and policy decision for every attempt.

### Permissions and approvals

Subagents receive least-privilege task-scoped tools. Approval is enforced by the application policy layer, not by agent instructions. Explicit user approval remains required for paid usage, secrets/credentials, production changes, migrations, destructive operations, merges, deployments, and any action already requiring approval under the platform policy. No agent may grant itself approval or delegate a privileged capability it does not possess.

### Observability and recovery

Persist task transitions and bounded structured events. Capture agent role, model/provider, timing, token/usage metadata when available, retry reason, dependency status, workspace revision, diff reference, validation evidence, and final disposition. Do not log secrets or full prompts by default. Cancellation propagates to child tasks and execution adapters.

Every running task has a bounded worker lease with an owner, random lease token, and expiry. Claims are atomic and concurrency-limited. Workers may renew only their own unexpired lease. Every result transition checks the current token and expiry, so a late worker cannot complete a task after lease loss. Expired leases are recovered with row locking and marked timed-out; retry remains a separate, bounded decision because not every task is safe to repeat. Worker adapters must check lease ownership before publishing external side effects or workspace changes.

### User experience

The primary chat remains the dominant interface. The Director narrates meaningful delegation and consolidated progress in the conversation. A subordinate task/activity view may expose the team, task graph, status, model assignment, usage, and findings. Users can inspect, pause, cancel, approve, and reject actions. Do not turn the product into a wall of agent chat transcripts.

## Implementation phases

1. **Contracts and tests**: task/role schemas, state machine, DAG validation, policy types, deterministic tests.
2. **Durable orchestration store**: tenant-scoped PostgreSQL records and event history, idempotent transitions, lease recovery. Add migrations only after review and explicit release approval.
3. **Eve adapter**: launch existing and new specialist roles through Eve while keeping orchestration domain types independent.
4. **Read-only parallel tasks**: architecture, research, security, and QA review with bounded concurrency.
5. **Isolated write tasks**: developer/refactoring/debugger tasks using existing OpenCode sandbox, isolated workspace revisions, conflict detection, and diff validation.
6. **Model routing**: per-task provider/model assignment, capability filtering, free-only mode, quotas, and transparent privacy/billing metadata.
7. **Product interface**: chat-first progress, inspectable task graph, pause/cancel, approvals, and results.
8. **Evaluation**: compare single-agent and orchestrated execution for correctness, latency, cost, recovery, and user-visible clarity.

## Acceptance criteria

- DAG validation rejects cycles, unknown dependencies, duplicate IDs, and invalid state transitions.
- Independent tasks can execute concurrently within configured limits; dependent tasks cannot start early.
- Tenant and workspace boundaries are enforced for every task and result.
- Every task has a role, policy decision, model/provider record, provenance, and bounded result.
- Cancellation and timeout propagate and leave no active child execution.
- A worker cannot renew or complete a task after its lease expires or another worker owns the current token.
- Retries are bounded, idempotent, and do not duplicate side effects.
- Conflicting write scopes are serialized or rejected.
- Free-only tasks cannot route to paid providers under any failure path.
- Subagents cannot approve privileged actions, merge, deploy, or change credentials.
- An independent review and validation evidence are required before proposed changes are accepted.
- User-visible status distinguishes completed work from proposed, blocked, or unverified work.

## Non-goals

- Unbounded autonomous agents or recursive spawning without quotas.
- Agents granting permissions to themselves or one another.
- Automatic self-modification of system prompts, policies, or role permissions.
- Automatic production deployment, merging, or destructive operations.
- Treating model-generated claims as verified test or execution evidence.


## Current implementation status (2026-12-24)

The implementation has advanced beyond the original contract in some areas, but the full lifecycle remains incomplete.

- Implemented and unit-tested: task DAG validation, durable task persistence, dependency-aware claiming, retry bounds, task lease ownership/tokens/expiry, lease renewal, expired-lease recovery, transactional workspace stability checks, task safety-gate propagation, bounded auction scoring, auction deadlines, candidate caps, and deterministic fallback ranking.
- Implemented: durable plan creation through an Eve workflow. Architect and QA Reviewer are called in separate role sessions; both must return structured acceptance, and blocker/high findings prevent persistence. Project-confidential review requires the configured local model route and has no hosted/paid fallback.
- Implemented specialist registry currently contains exactly two analysis-only agents: `architect` for the `architect` role and `qa-reviewer` for `independent-reviewer`. Both declare text-only capability, project-confidential privacy compatibility, and free-only billing. Registry resolution uses the existing auction eligibility policy and returns no candidate for unsupported roles or incompatible task policy.
- The registry intentionally does **not** map QA Reviewer to `test-engineer`: the current QA agent has no execution tools and cannot truthfully run tests. It does not map Architect to developer or coding roles. Other role names in the task schema are future extension points, not currently executable specialists.
- Registry profiles are returned as defensive copies so consumers cannot mutate the internal policy catalogue. Agent-supplied historical success rates/task counts remain ignored until independently verified outcome evidence exists.
- Not implemented: a durable worker that invokes specialists for claimed tasks, repository write execution through a task-scoped adapter, structured task result persistence, independent acceptance verification of execution results, and verified-outcome reputation feedback. The existing OpenCode command tool still requires per-command human approval and is not callable by these analysis-only subagents.
- Therefore, the current auction and registry are policy/selection foundations, not an end-to-end execution pipeline. No task should be represented as executed merely because it has been persisted or a specialist profile is eligible.

### Worker identity boundary (verified 2026-12-24)

The current lease implementation is not yet an independently authenticated background-worker security boundary. `claimReadyTasks`, `renewTaskLease`, and task transitions accept a user subject and re-check active workspace write membership inside their database transaction. The `workerId` value is validated and stored as the lease-owner label, then compared with the current row alongside the lease token and expiry. It is not proof of a worker service identity. This is useful user-authorized lease bookkeeping, but it must not be described as an autonomous worker principal or used to authorize a generic background service.

Before a durable worker is enabled, it needs an independently authenticated service identity and a task-scoped authorization path. Tenant, workspace, orchestration, task, worker identity, lease token/fencing generation, and expiry must be bound and checked transactionally. Expired leases and stale fencing generations must be rejected by the database authorization boundary, not merely by caller-supplied labels. Maintenance/reconciliation identity must remain separate from task-worker identity. Until those controls are implemented and verified, no background worker may claim, renew, or publish task results using `workerId` alone.


### Activity attribution boundary (verified 2026-12-24)

The original activity trigger inferred `actor_kind = 'worker'` whenever a task row had a non-null `lease_owner`. That field is only a caller-supplied lease label, not an authenticated worker identity. Migration `0013_unverified_worker_actor_attribution` changes database-generated task activity to `actor_kind = 'system'` with a null actor reference until a separately authenticated worker context exists. This avoids presenting a lease label as verified actor attribution. The PostgreSQL integration test asserts that even a task claimed with a non-empty lease-owner label produces system-attributed events.
