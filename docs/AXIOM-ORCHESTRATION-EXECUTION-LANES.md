# Axiom orchestration execution lanes

Status: implemented as a schema and scheduler-isolation slice on the stacked draft PR. This is not yet the transactional local-worker coordinator or end-to-end execution proof.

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

## Still required

The next slice must implement a transaction-scoped local coordinator with a single canonical lock order. It must lock orchestration and workspace state, select a dependency-ready local-worker task, validate the exact committed snapshot and unused task-specific grant, consume that grant and insert the worker job while the task is still queued, then assign the task lease and bind the task fencing tuple to the job before commit. The generic provider scheduler and local coordinator must share concurrency accounting and have a race test proving exactly one path can claim a task.

The worker claim, renewal, result, cancellation, suspension, revocation and recovery paths must then validate and mutate both the worker job and orchestration task atomically. Until that bridge exists, the two queues remain separate and this lane marker alone is not evidence of local-worker orchestration.
