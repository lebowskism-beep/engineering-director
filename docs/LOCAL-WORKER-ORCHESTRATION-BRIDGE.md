# Local Worker to Durable Orchestration Bridge

## Status

Design requirement discovered during integration audit. The current local-worker queue and durable orchestration task graph are separate state machines. Do not treat a worker job result as an orchestration task completion until the bridge described here is implemented and tested.

## Observed current behavior

- Orchestration tasks have their own queued, ready, running, and terminal states.
- A running orchestration task is protected by lease_owner, lease_token, lease_expires_at, and an attempt counter. Renewal and terminal transitions require the current lease token and an unexpired lease.
- Local worker jobs independently have queue status, worker attempts, a fencing token, a lease, immutable result records, and idempotent result submission.
- A worker job references an orchestration ID and task ID, but result submission currently finalizes only the worker attempt and worker job.
- Enqueue currently accepts orchestration tasks in queued or ready state. It does not acquire the orchestration task lease.
- Worker-job lease renewal currently renews the worker lease; it does not renew the orchestration task lease.
- Consequently, a worker can finish and produce valid immutable evidence while the orchestration task remains unfinished. The two statuses must not be conflated.

## Required bridge invariants

1. One authoritative task lease. Before execution begins, a coordinator must atomically acquire the orchestration task lease and bind the exact lease token, owner, orchestration ID, task ID, and attempt to the worker job.
2. No lease substitution. A worker-job fencing token does not replace the orchestration task lease token. Both must be checked independently.
3. Bounded lifetime. Worker lease renewal and orchestration lease renewal must be coupled transactionally, with both bounded by the task/job maximum runtime. A worker must not keep a task alive after its job is cancelled, revoked, expired, or exhausted.
4. Fenced result commit. Result acceptance must verify tenant, workspace, orchestration, task, job, worker, worker attempt, worker fencing token, task lease owner, task lease token, and both unexpired leases in one transaction.
5. Atomic evidence and transition. The immutable worker result, worker attempt/job terminal state, orchestration task transition, and orchestration aggregate refresh must commit or roll back together. Preserve idempotent exact-result replay.
6. Explicit result semantics. Passed can satisfy only the worker capability's declared acceptance evidence. It does not automatically prove every task acceptance criterion. Failed, blocked, and cancelled must map to explicit orchestration outcomes and retry policy; worker-job retry exhaustion must not leave a task running forever.
7. Dependency and concurrency integrity. Claiming through the worker path must obey orchestration dependencies, max concurrency, cancellation, approval holds, and task retry limits. A task cannot be claimed independently by both the orchestration scheduler and local worker scheduler.
8. Auditable actor attribution. Worker-originated state transitions must be attributed to a system/worker actor according to the established database trigger contract. Human attribution is reserved for authenticated user actions. Do not forge a user actor or mutate append-only activity events.
9. Recovery is paired. Expired worker leases, revoked workers, cancelled jobs, and failed result submission must reconcile the associated orchestration lease and task state without allowing a stale worker to commit.
10. Project completion remains aggregate. The project run is complete only after all required orchestration tasks reach valid terminal states and the aggregate status is refreshed in the same transaction.

## Recommended implementation sequence

1. Introduce a coordinator operation that atomically claims an eligible orchestration task and creates/binds its local worker job. Lock the orchestration row and task row in a consistent order shared with cancellation and scheduler claims.
2. Persist the exact orchestration task lease token/owner and task attempt on the worker job. Do not return the token to an untrusted worker unless the protocol requires it; the trusted server can retain and validate it.
3. Couple worker heartbeat renewal to task lease renewal in one transaction and reject renewals if either lease is stale or the worker/workspace is inactive.
4. Extend result submission to lock and validate both lease tuples, insert immutable evidence, finalize the worker job/attempt, transition the task, and refresh project-run status atomically.
5. Define retry semantics for each worker result and ensure a new worker job can be created for a new orchestration task attempt without reusing stale execution grants or snapshots.
6. Add migration, state-machine tests, transaction rollback tests, idempotent replay tests, stale-fencing tests, concurrent-claim tests, cancellation/revocation tests, and exact-head integration tests.
7. Only then advertise the local worker as an orchestration-backed execution capability.

## Explicit non-goals

- Do not let a worker mark an entire project run successful.
- Do not infer acceptance from exit code alone.
- Do not bypass human approvals, task dependencies, or execution grants.
- Do not add arbitrary shell execution or broaden the current node_builtin_tests capability.
- Do not use paid/metered infrastructure or hidden fallback to make the bridge pass.
- Do not merge or deploy as part of this work.

## Acceptance gate

A single end-to-end test must create an authorized project task, claim it exactly once through the coordinator, execute a fixed local-worker capability, submit a result, and prove from database state that immutable evidence, worker state, task state, and project-run aggregate are mutually consistent. The same test must prove that stale worker fences, expired task leases, revoked workers, duplicate results with changed digests, cancellation races, and transaction failures cannot produce a false task completion.