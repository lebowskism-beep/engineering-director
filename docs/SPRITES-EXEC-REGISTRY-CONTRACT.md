# Sprites exec registry transaction contract

Status: tenant-scoped process metadata, a binary-safe output ledger, a 16 MiB combined per-process output cap, a 256 MiB per-tenant quota, seven-day output expiry with lazy pruning, Eve invocation identity, and an injected Sprites exec adapter are implemented. Migration `0004_sprites_exec_registry.sql` defines process metadata; migration `0005_sprites_exec_output_ledger.sql` defines stdout/stderr chunk storage; migration `0006_sprites_exec_invocation_identity.sql` binds a stable Eve call ID to a SHA-256 command-payload digest; migration `0007_sprites_exec_output_quota.sql` enforces the per-process cap; migration `0008_sprites_exec_tenant_quota_retention.sql` adds atomic per-tenant usage reservations and seven-day chunk expiry. The repository appends each bounded chunk and advances the process offset in the same transaction. The adapter persists output before emitting it, replays retained chunks after worker recovery, reattaches to a running process on retry, and replays completed output plus exit code after a process has exited. A missing or inconsistent chunk fails closed. The first-party `run_command` tool requires explicit approval for every invocation and is available only when the opt-in Sprites provider is configured. The generic sandbox path still uses random process identities. Sprites remains disabled by default and has not been live-tested against a provisioned Sprite. Do not claim exactly-once command execution or consumer delivery.

## Scope and invariants

The process metadata registry coordinates one remote Sprites exec process with one Eve session. It must never store command source, environment variables, stdin, credentials, repository contents, or customer files.

The separate output ledger stores only binary stdout/stderr chunks and their ordering metadata. It is scoped by the same complete identity and must never be used to store command input or secrets.

Every read and write is scoped by all of:
- verified application tenant ID;
- Eve session ID;
- provider process ID.

The database composite foreign key binds the tenant and Eve session to `app.agent_sessions`. Durable tool execution derives a stable process UUID from the verified tenant, Eve session, and Eve `ctx.callId`. The stored payload hash must match on retry; a reused call ID with different command input fails closed. Raw command text and environment values are not stored in the metadata registry.

Sprite identity is immutable after creation: provider Sprite ID, deterministic name, and external ownership group must match the exact expected session mapping. Never adopt a resource based on name prefix alone.

## State transitions

Allowed lifecycle transitions:
- `starting -> running`: the remote WebSocket supplied a valid `session_info` and the returned exec session ID was persisted.
- `starting -> failed`: spawn failed before a usable remote session was established.
- `starting -> cancelled`: cancellation won before the process was confirmed running.
- `starting -> lost`: the provider resource/session disappeared before a usable process could be recovered.
- `running -> exited`: a valid remote exit frame was received and its exit code was persisted.
- `running -> cancelled`: remote cancellation was confirmed, not merely inferred from closing a local socket.
- `running -> lost`: the remote session is no longer attachable or the provider confirms it no longer exists.
- `running -> failed`: a terminal provider error makes continued execution impossible and is classified as non-retryable.

Terminal states never transition back to active. A new attempt requires a new provider process ID and an explicit higher-level decision. The adapter must never silently rerun arbitrary shell commands after losing a process.

## Atomic repository operations

Implement these as short SQL transactions or single conditional statements. All updates increment `version`; stale writers must receive a conflict result rather than overwrite newer state.

1. **Create starting record**: insert with a caller-generated process UUID, tenant/session scope, exact Sprite identity, `lifecycle_state='starting'`, `output_offset=0`, and `version=0`. Use the tenant/session/provider-process unique key for idempotency. On conflict, read and compare the full immutable identity. Any mismatch is a hard error.
2. **Record remote session**: update only where the scoped row is `starting`, `exec_session_id IS NULL`, and `version` equals the caller's expected version. Set the remote session ID, state to `running`, attach timestamp, and increment version. A duplicate identical session-info message is idempotent; a different remote ID is a conflict.
3. **Claim attachment**: atomically set a unique worker owner and short expiry only when state is `running` and the current lease is absent or expired. Include tenant/session/process key and expected version in the predicate. Return the new version and lease expiry. A live lease held by another worker prevents attachment.
4. **Renew/release attachment**: renew only when the owner matches and the lease has not expired. Release only when owner matches. A worker that lost its lease cannot write output offsets or process state.
5. **Append output chunk**: in one transaction, verify the active attachment owner, unexpired lease, expected metadata version, expected prior output offset, and next sequence. Insert the binary chunk into `app.sprites_exec_output_chunks`, then advance `app.sprites_exec_processes.output_offset` and its version. Both writes must commit or roll back together. Chunk sequence and combined byte offsets are monotonic; `end_offset - start_offset` must equal the exact binary payload length. The database and repository enforce a 16 MiB combined stdout/stderr cap per process and a 256 MiB combined cap per tenant. Output chunks expire after seven days; new output writes drain successive bounded batches of expired chunks before reserving quota and release tenant usage. Existing tenants that exceed the new cap at migration time retain their existing output, but cannot add more output until retention reduces usage below the cap. A duplicate identical append may be treated as idempotent only after comparing all identity, sequence, offset, channel, and byte fields. A conflicting replay must fail closed.
6. **Set terminal state**: update only from the expected active state, with matching owner/version where applicable. Persist exit code only for `exited`; set `completed_at`; clear attachment owner/lease; increment version. Duplicate identical terminal events are idempotent, conflicting terminal events fail closed.
7. **Reconcile stale records**: list only tenant-scoped active records whose lease expired or whose age exceeds a bounded recovery threshold. Reconciliation must inspect the exact Sprite and remote exec session. It may reattach only within the provider's documented 30-second window. If that window has expired, mark `lost`, do not replay or restart the command.

## Stream and crash semantics

- Keep the WebSocket attached for the command's lifetime whenever possible.
- Persist each output chunk before exposing it to the consumer-facing stream. The append and process offset update must be one database transaction.
- On transient socket loss, claim/retain the process record and reattach immediately using the saved remote session ID and last committed output offset.
- On worker recovery, replay chunks by monotonically increasing sequence and byte offset before consuming new frames from the attached remote socket. Consumers must not depend on the previous worker's in-memory stream buffer.
- A process worker crash must not cause a second worker to attach concurrently while a valid lease exists.
- A stale worker must be fenced out by owner + version + lease checks even if its old socket later emits frames.
- If the provider's 30-second reattach window expires, preserve the fact that execution was lost. Do not report success, infer an exit code, or automatically repeat the command.
- The adapter persists and replays output chunks, with a 16 MiB combined per-process cap. It does not yet implement consumer acknowledgements or scheduled cleanup during idle periods. Expired output is pruned lazily on subsequent writes in successive batches of at most 1,000 rows. A write drains all currently unlocked expired rows before attempting its quota reservation. Existing over-cap usage is grandfathered at migration time and blocks additional output until retention brings it below the cap. This provides worker-restart replay for retained chunks, not exactly-once delivery to a consumer.

## Required tests before enabling Sprites for customer workloads

- Two workers race to claim one running process; exactly one claim succeeds.
- A stale owner cannot renew, advance output, release another worker's lease, or set terminal state.
- Concurrent offset writes with the same expected offset cannot both commit.
- Output offset never decreases and never skips because of an out-of-order write.
- Duplicate session-info and duplicate terminal events are idempotent only when identical.
- A mismatched tenant/session/process tuple cannot read or mutate another row.
- A stale lease can be reclaimed, while a live lease cannot.
- Recovery inside the provider window attaches to the same exec session and resumes from the persisted offset.
- Recovery after the provider window marks the process lost and never starts a replacement command.
- Worker crash between receiving bytes, persisting bytes, and replaying bytes demonstrates the durable replay boundary without silent data loss.
- Scheduled cleanup during idle periods and broader multi-worker fault/recovery tests must be completed before the feature is enabled for customers. CI includes a two-connection race test for the tenant quota reservation.

## Gate

Do not enable Sprites for customer workloads until SQL-backed concurrency tests, durable output-ledger repository tests, adapter recovery tests, cancellation tests, file-transfer tests, provider contract tests, output quotas/retention, and a no-customer-data live proof have passed. No migration has been applied to Neon and no Fly resource has been provisioned.


## Durable remote termination

A local terminal transition that requires remote cleanup records a tenant-scoped
termination intent in `app.sprites_exec_termination_outbox` in the same database
transaction. The outbox stores only process identity and provider session
metadata, not command contents, environment values, credentials, or output.

Workers claim pending intents with `FOR UPDATE SKIP LOCKED` and a bounded lease.
Each claim receives a fresh fencing token. Only the current owner and token may
resolve or reschedule the intent. Expired leases can be reclaimed by another
worker. Provider `404` responses are treated as already terminated. Other
provider failures are retained with a bounded error string and retried using
bounded exponential backoff.

The adapter exposes `reconcileTerminations({ limit, scope })` as an idempotent
reconciliation entry point and opportunistically runs a bounded pass during
subsequent spawn/resume activity. This does not guarantee retries while the
service is idle: a scheduled worker remains necessary before Sprites execution
can be considered production-ready. Sprites remains opt-in.
