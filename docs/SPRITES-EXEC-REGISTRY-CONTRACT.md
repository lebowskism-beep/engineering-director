# Sprites exec registry transaction contract

Status: tenant-scoped SQL repository, injected Sprites exec process adapter, and authenticated WebSocket connector are implemented as separate components. Migration `0004_sprites_exec_registry.sql` defines the metadata table; `src/db/sprites-exec-registry.ts` implements scoped SQL operations; `src/sandbox/sprites/exec-process-adapter.ts` coordinates spawn, session persistence, leases, byte streams, offset replay, and reconnects; `src/sandbox/sprites/websocket-connector.ts` constructs authenticated versioned exec/attach requests and remote kill calls through an injected server-side WebSocket factory. Connector tests cover request construction, attachment offsets, error mapping, and idempotent missing-session cancellation. Environment values are blocked from URL query strings unless explicitly opted in. CI applies the migration and runs PostgreSQL constraint tests, but it does not yet prove concurrent worker behavior against a live shared database. The WebSocket factory is backed by Undici for Node runtime handshake headers, but the connector is not yet wired to Eve's provider lifecycle. Do not treat this as end-to-end sandbox execution.

## Scope and invariants

The registry coordinates one remote Sprites exec process with one Eve session. It stores metadata only. It must never store command source, environment variables, stdin, stdout/stderr bytes, credentials, repository contents, or customer files.

Every read and write is scoped by all of:

- verified application tenant ID;
- Eve session ID;
- provider process ID.

The database composite foreign key binds the tenant and Eve session to `app.agent_sessions`. A provider process UUID is generated before remote spawn and is the idempotency identity for retries of registry creation, not permission to rerun a command.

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
5. **Advance output offset**: update only when tenant/session/process, current owner, unexpired lease, `lifecycle_state='running'`, expected version, and expected prior offset all match. The next offset must be greater than or equal to the previous offset. Persist the provider-defined output byte offset only after the corresponding bytes have been accepted by the consumer-facing stream. Increment version in the same update.
6. **Set terminal state**: update only from the expected active state, with matching owner/version where applicable. Persist exit code only for `exited`; set `completed_at`; clear attachment owner/lease; increment version. Duplicate identical terminal events are idempotent, conflicting terminal events fail closed.
7. **Reconcile stale records**: list only tenant-scoped active records whose lease expired or whose age exceeds a bounded recovery threshold. Reconciliation must inspect the exact Sprite and remote exec session. It may reattach only within the provider's documented 30-second window. If that window has expired, mark `lost`, do not replay or restart the command.

## Stream and crash semantics

- Keep the WebSocket attached for the command's lifetime whenever possible.
- Renew the attachment lease both while waiting for socket events and while a consumer's backpressure pauses output delivery; the lease must not expire simply because a downstream reader is slow.
- On transient socket loss, claim/retain the process record and reattach immediately using the saved remote session ID and last committed output offset.
- The adapter advances the combined stdout/stderr byte offset after enqueueing each raw frame to the consumer-facing stream. A crash after enqueue but before the SQL offset commit can replay that frame after reattachment. This is an at-least-once boundary, not exactly-once delivery; Eve's current byte-stream interface has no acknowledgement hook with which to atomically commit consumer receipt. Never claim exactly-once semantics until a downstream offset/deduplication contract exists.
- Never advance the offset before output is delivered. That would create unrecoverable gaps.
- A process worker crash must not cause a second worker to attach concurrently while a valid lease exists.
- A stale worker must be fenced out by owner + version + lease checks even if its old socket later emits frames.
- If the provider's 30-second reattach window expires, preserve the fact that execution was lost. Do not report success, infer an exit code, or automatically repeat the command.

## Required tests before Eve provider integration

- Two workers race to claim one running process; exactly one claim succeeds.
- A stale owner cannot renew, advance output, release another worker's lease, or set terminal state.
- Concurrent offset writes with the same expected offset cannot both commit.
- Output offset never decreases and never skips because of an out-of-order write.
- Duplicate session-info and duplicate terminal events are idempotent only when identical.
- A mismatched tenant/session/process tuple cannot read or mutate another row.
- A stale lease can be reclaimed, while a live lease cannot.
- Recovery inside the provider window attaches to the same exec session and resumes from the persisted offset.
- Recovery after the provider window marks the process lost and never starts a replacement command.
- Worker crash between receiving bytes, delivering bytes, and persisting offset demonstrates the documented at-least-once/replay boundary without silent data loss.

## Gate

Do not wire this repository into Eve or enable Sprites until SQL-backed concurrency tests, the injected WebSocket process adapter, cancellation tests, file-transfer tests, provider contract tests, and a no-customer-data live proof have passed. No migration has been applied to Neon and no Fly resource has been provisioned.
