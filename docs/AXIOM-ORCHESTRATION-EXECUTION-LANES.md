# Axiom orchestration execution lanes

Status: partially implemented across stacked draft PRs. Migration 0045 and scheduler isolation are implemented; a transaction-scoped dispatch coordinator is now present. Worker claim/renew/result binding and end-to-end execution proof remain outstanding.

## Contract

Every durable orchestration task has a persisted `execution_target`:

- `provider`: the existing in-process/provider scheduler lane. This is the backward-compatible default for all pre-existing rows and newly created tasks that omit a target.
- `local_worker`: reserved for the separately paired, explicitly authorized local-worker execution path.

The target is part of the immutable plan fingerprint and is persisted with the task. The generic provider scheduler must only select `provider` tasks. A `local_worker` task remains queued until the local coordinator claims it through the dedicated transaction path.

## Concurrency accounting

Both lanes share the same orchestration `max_concurrency` budget. Once a lane-specific coordinator transitions a task to `running`, the existing aggregate count of `running` and `ready` tasks accounts for it. A task must never be moved to `ready` or `running` by the generic provider claim path when its target is `local_worker`.

## Compatibility and security

- Migration 0045 adds a non-null checked column with default `provider`, preserving all existing task behavior.
- A partial index supports dependency-ready local-worker task discovery.
- The pure ready-task selector and durable generic SQL scheduler both exclude local-worker tasks.
- The target is validated in the task graph and included in the project-run request fingerprint so idempotency cannot silently change execution lanes.
- The local-worker capability remains limited to `node_builtin_tests`; this field does not imply source-authoring or arbitrary shell authority.

## Transactional dispatch slice

`dispatchLocalWorkerOrchestrationTask` now reserves a local-worker task under one caller-owned transaction:

1. Lock the orchestration row and verify it remains dispatchable.
2. Lock the workspace row and require active status.
3. Lock the exact task row, require the persisted `local_worker` target, and verify all dependencies succeeded.
4. Count other `running` and `ready` tasks against the shared orchestration concurrency limit.
5. Move a queued task to `ready` to reserve its slot.
6. Consume the exact task/snapshot/capability execution grant and enqueue the fixed local-worker job in the same transaction.

The enqueue helper now locks workspace before task, validates the task lane, and uses a non-locking existing-job lookup before grant locking. A concurrent duplicate that waits on a consumed grant rechecks for the already committed job instead of creating a second job. Migration 0045 also strengthens the database trigger so direct job insertion for a provider-lane task is rejected.

Grant creation now follows the same orchestration -> workspace -> task order and only issues a grant for a local-worker task. A partial unique index permits only one queued/leased job per orchestration task, regardless of snapshot or capability. Replaying the same grant returns its existing job; a different grant or snapshot cannot create a parallel active job. A new job is permitted only after the previous job is terminal and the orchestration task has been explicitly returned to `queued`.

The task remains `ready` after dispatch. This reserves concurrency, but it is not yet a running task lease. The worker claim transaction must atomically transition it to `running`, bind the worker job/attempt fencing tuple to the task lease, and reject stale/cancelled/suspended parent state before any execution is delivered.

## Still required

The next slice must implement a transaction-scoped local coordinator with a single canonical lock order. It must lock orchestration and workspace state, select a dependency-ready local-worker task, validate the exact committed snapshot and unused task-specific grant, consume that grant and insert the worker job while the task is still queued, then assign the task lease and bind the task fencing tuple to the job before commit. The generic provider scheduler and local coordinator must share concurrency accounting and have a race test proving exactly one path can claim a task.

The worker claim, renewal, result, cancellation, suspension, revocation and recovery paths must then validate and mutate both the worker job and orchestration task atomically. Until that bridge exists, the two queues remain separate and this lane marker alone is not evidence of local-worker orchestration.
