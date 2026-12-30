# Axiom orchestration execution lanes

Status: partially implemented across stacked draft PRs. Migration 0045 and scheduler isolation are implemented; the local coordinator, task-bound worker leases, atomic evidence handoff, and cancellation fencing are implemented in draft work and remain subject to exact-head CI and PostgreSQL acceptance.

## Contract

Every durable orchestration task has a persisted `execution_target`:

- `provider`: the existing in-process/provider scheduler lane. This is the backward-compatible default for all pre-existing rows and newly created tasks that omit a target.
- `local_worker`: reserved for the separately paired, explicitly authorized local-worker execution path.

The target is part of the immutable plan fingerprint and is persisted with the task. The generic provider scheduler must only select `provider` tasks. A `local_worker` task remains queued until the local coordinator claims it through the dedicated transaction path.

## Concurrency accounting

Both lanes share the same orchestration `max_concurrency` budget. Once a lane-specific coordinator transitions a task to `running`, the existing aggregate count of `running` and `ready` tasks accounts for it. A task must never be moved to `ready` or `running` by the generic provider claim path when its target is `local_worker`.

## Compatibility and security

- Migration 0045 adds a non-null checked column with default `provider`, preserving all existing task behavior.
- A partial unique index permits only one queued/leased worker job per orchestration task, regardless of snapshot or capability.
- The pure ready-task selector and durable generic SQL scheduler both exclude local-worker tasks.
- The target is validated in the task graph and included in the project-run request fingerprint so idempotency cannot silently change execution lanes.
- The local-worker capability remains limited to `node_builtin_tests`; it does not imply source-authoring or arbitrary shell authority.
- A new execution grant is refused while a task already has an active worker job.

## Transactional dispatch

`dispatchLocalWorkerOrchestrationTask` reserves a local-worker task under one caller-owned transaction:

1. Lock the orchestration row and verify it remains dispatchable.
2. Lock the workspace row and require active status.
3. Lock the exact task row, require the persisted `local_worker` target, and verify all dependencies succeeded.
4. Count other `running` and `ready` tasks against the shared orchestration concurrency limit.
5. Move a queued task to `ready` to reserve its slot.
6. Consume the exact task/snapshot/capability execution grant and enqueue the fixed local-worker job in the same transaction.

The enqueue helper validates the task lane and immutable snapshot. A concurrent duplicate that waits on a consumed grant rechecks for the already committed job instead of creating a second job. Direct job insertion for a provider-lane task is rejected by the database trigger.

## Task-bound worker lease bridge

The worker claim, renewal, snapshot transfer, result, cancellation, and project-run cancellation paths now use the canonical parent lock order:

`orchestration -> workspace -> task -> snapshot -> grant -> worker -> job -> attempt`.

- Claim locks and revalidates the exact parent orchestration, active workspace, dependency-ready local-worker task, committed current snapshot, consumed unexpired grant, registered worker, and queued job. It atomically creates the worker lease and the matching task lease with the same fencing token, attempt number, and millisecond-aligned expiry.
- Renewal extends the worker job, orchestration task, and attempt leases together or none of them. Paused workers may finish an existing lease but cannot claim new work. Revoked workers cannot renew or submit results.
- Snapshot transfer requires the exact live task/job/attempt fencing tuple and rechecks the committed snapshot.
- Cancellation locks the same parent chain and invalidates the task, job, and attempt together. Project-run cancellation also revokes unused grants and cancels every queued/leased worker job and active attempt in the orchestration.
- Expired worker jobs retain their previous task fence while queued for reclaim. A subsequent claim must match the expired task lease before it can replace the fence. A terminal, cancelled, suspended, revoked, expired-grant, or mismatched parent cannot be claimed.

## Evidence is not acceptance

A worker result is immutable evidence tied to the exact job attempt, fencing token, capability, and snapshot digest. A `passed` result proves only that the fixed `node_builtin_tests` capability passed on that snapshot. It does **not** prove that the complete orchestration task is done.

Result submission atomically finalizes the worker job and attempt, stores the immutable result, clears the worker lease, and leaves the orchestration task in `running` with `local_worker_evidence_pending_acceptance`. Axiom must inspect the evidence against the full task brief and all acceptance criteria. A separate, fenced acceptance operation must then decide whether to mark the task succeeded, failed, or retryable. Worker capability output alone must never satisfy unrelated acceptance criteria.

## Still required

- Exact-head CI, restricted-migrator verification, and browser E2E must pass for the final draft head.
- Add the separate Axiom acceptance/evidence-review operation. It must consume the exact immutable result and task brief, record its decision and rationale, and transition the task under a fresh task-state fence. It must not infer success from a test runner status alone.
- Add real PostgreSQL concurrent-connection tests for claim versus cancellation, renewal versus suspension/revocation, result versus cancellation, and expired-lease recovery. Unit mocks and migration proofs are not substitutes.
- Pair a real Linux/WSL2 worker only after explicit operator approval, then prove a complete queue -> claim -> snapshot -> isolated execution -> renew -> result -> Axiom acceptance flow against a dedicated non-production workspace.
- Axiom still needs a real source-authoring capability and first-run end-to-end product acceptance. `node_builtin_tests` is only a fixed test capability, not a source-editing or arbitrary-build agent.
- No real worker pairing, user-machine key generation, production migration, deployment, merge, or Axiom runtime round trip is authorized or claimed by this work.
