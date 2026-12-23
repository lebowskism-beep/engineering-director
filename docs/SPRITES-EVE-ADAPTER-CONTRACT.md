# Sprites 2 Eve provider contract and recovery design

Status: design only. No Fly account, token, Sprite, or customer workload has been provisioned. The control-plane prototype is not a usable Eve sandbox provider.

## Versioned contract

This design is pinned to the exact Eve 1.24.0 source revision `8ffca21` and its public export `eve/sandbox/provider`.

The provider lifecycle is:

- `prepare(ctx)`: build a JSON-compatible template artifact. This is a build-time operation, not a session start.
- `start(ctx, options, artifact)`: idempotently create or retrieve the one sandbox for `ctx.session.id`; return a `SandboxConnection` and JSON-compatible provider state.
- `resume(ctx, artifact, state)`: reconnect to the exact resource recorded in state. It must not silently create a replacement. Missing resources raise `SandboxSessionGoneError`.
- `onSessionIdle(ctx, state, options)`: stop compute but retain the durable workspace. It must never start or resume a Sprite.
- `onSessionEnd(ctx, state, options)`: idempotently delete resources for the exact session identity. Missing resources are success.
- `close()` on a connection releases only process-local resources and must not stop/delete the remote Sprite.

Eve's connection interface requires:

- `spawn({ command, env, workingDirectory, signal, stdin })` returning byte-stream stdout/stderr, `wait()`, `kill()`, and optional writable byte-stream stdin. Commands run as Bash login-shell scripts. Abort must kill the remote process tree.
- `readFile({ path, signal })` returning bytes/byte stream or null only for a missing path.
- `writeFiles({ files, signal })` creating parent directories and overwriting files.
- `removePath({ path, force, recursive, signal })` with the documented missing/non-empty behavior.
- An absolute `workspaceRoot` (normally `/workspace`) that exists before the first command.

The public types are in Eve 1.24.0 `packages/eve/src/sandbox/provider.ts` and `packages/eve/src/shared/sandbox-session.ts`. The public export is `packages/eve/src/public/sandbox/provider.ts`.

## Sprites 2 transport requirements

- Use the versioned Sprites 2 API and require exact resource identity plus the host-enforced single-rule deny-all policy before exposing a connection.
- Preserve the stopped-create -> apply policy -> read back policy -> start -> verify identity and policy order already prototyped in `src/sandbox/sprites/control-plane.ts`.
- Use WebSocket exec for byte-accurate streaming. Parse the initial `session_info` text message and binary frame types: stdin 0, stdout 1, stderr 2, exit status 3, stdin EOF 4.
- Treat stdout/stderr as bytes. Do not decode to text in the transport layer.
- Support attach/re-attach by exec session ID and output byte offset. The documented reattach window is only 30 seconds after disconnect.
- Treat token expiry, Sprite/server restart, transient close, process exit, and expired reattach window as distinct states. A transient close must not be reported as process completion.
- Use a safe, bounded file-transfer protocol over exec until Sprites 2 file API operations are supported. Validate absolute paths, reject traversal/NUL, and pass paths as safely quoted data, never by concatenating untrusted path text into shell source. Bound file size, command duration, and transfer chunks.
- Cancellation must close/abort the remote process tree and be idempotent. Closing a local socket alone is not proof that the command stopped.

## Critical durability boundary

Eve's `SandboxConnection` is a live connection object. Its `spawn()` method can create processes after `start()` has returned, but the provider lifecycle's JSON `state` is returned only by `start()` and is later supplied to `resume()` / lifecycle hooks. The connection contract has no callback for updating that state when a later exec session is created.

Therefore, persisting only the Sprite identity in Eve provider state is insufficient to recover an active command after an Eve worker dies. The exec session ID and last delivered output offset must be written to a shared durable store as part of spawn/stream handling. `ctx.storagePath` is documented only as a host directory the provider may use; it is not a cross-process or cross-deployment durability guarantee and must not be treated as the shared registry.

Migration `0004_sprites_exec_registry.sql` now defines the first metadata-only registry schema. It is tenant-scoped through a composite foreign key to `app.agent_sessions`, tracks one provider process per tenant/session, enforces unique remote exec-session IDs within a tenant, and records a monotonic output offset, version, lifecycle state, and expiring attach lease. It deliberately excludes command text, environment values, output bytes, credentials, and customer files. The migration is committed but not applied. The SQL repository contract and atomic state transitions still need implementation and tests.

Minimum record key: application namespace + Eve session ID + provider process ID. Minimum fields: Sprite ID/name and ownership identity, Sprites exec session ID, process lifecycle state, monotonic stdout/stderr offsets (or a single protocol-defined byte offset), last attach timestamp, and update/version metadata. Records need atomic compare-and-swap or equivalent concurrency control, expiry/reconciliation, and tenant scoping. No raw credentials or customer file contents belong in this registry.

A recovery attempt must atomically claim/reconcile the process record, attach within the 30-second provider window, resume output at the last committed offset, and prove no gaps or duplicates. If the window expired, mark the process lost. Do not claim that the command completed successfully or silently rerun it: rerunning arbitrary commands is not idempotent.

## Implementation sequence and gates

1. Finish the pure WebSocket frame parser and state machine with fake-socket tests: fragmented messages, binary payloads, interleaved stdout/stderr, stdin, EOF, exit status, close codes, duplicate frames, and malformed frames.
2. Define and test the shared durable exec-session registry contract, including concurrent attach claims, atomic offset advancement, worker crash, and expiry. Use the existing Postgres infrastructure only after schema, migration, tenant isolation, and lifecycle ownership are reviewed.
3. Implement the Sprites command process adapter against injected HTTP/WebSocket clients. Prove cancellation, output replay, backpressure, and process-tree termination.
4. Implement safe file transfer and path validation with binary fixtures, large-file limits, symlink/traversal tests, partial-write cleanup, and interruption recovery.
5. Implement the Eve provider lifecycle around the adapter, including stopped provisioning, resume policy verification, idle stop, and idempotent delete.
6. Add provider contract tests using Eve's public types and fake connections.
7. Run all CI checks. Only then request authorization for a no-customer-data live Sprite proof.
8. Do not enable the provider or remove Vercel until the live proof, failure injection, security review, cost/compliance review, and separate disposable execution-provider migration pass.

## Non-goals for the first adapter increment

- No customer repository or secret data.
- No Fly account/token/resource provisioning without explicit user authorization.
- No production provider selection, Vercel removal, or deployment.
- No assumption that a 30-second reattach window is equivalent to durable process execution.
