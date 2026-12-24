# Sprites 2 Eve provider contract and recovery design

Status: the Sprites 2 control plane, tenant-scoped SQL registry, durable process adapter, authenticated WebSocket connector, and Eve sandbox provider are implemented. `agent/sandbox.ts` wires `agent/providers/sprites-sandbox.ts` into Eve behind the explicit `ENGINEERING_DIRECTOR_SANDBOX_PROVIDER=sprites` opt-in. The provider manages tenant-bound session registration, deterministic Sprite lifecycle, workspace bootstrap, idle stop, teardown, and process-registry fencing. The `run_command` tool uses the provider's `runDurable` extension with Eve's `ctx.callId` to derive a stable process identity and payload hash; a repeated call can reattach to the recorded process rather than launching a second command. Fake-transport and provider/tool tests cover these paths, but live Sprites verification and full Eve worker-crash recovery have not been demonstrated. Per-command environment forwarding remains disabled. No Fly account, token, Sprite, or customer workload has been provisioned.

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
- Cancellation must signal the remote process tree through a separately bounded cleanup request; never pass the already-aborted execution signal to the kill request. Closing a local socket alone is not proof that the command stopped.
- Attachment leases must continue renewing while bounded output queues apply backpressure, not only while waiting for the next WebSocket event.

## Official JavaScript SDK assessment

The official `@fly/sprites` JavaScript SDK (source reviewed at `superfly/sprites-js`, version 0.3.0) uses Node 24's WebSocket implementation with custom authorization headers and provides Node-style command streams. It supports detached sessions and reattaching by session ID.

It is not sufficient as the durable transport without modification:

- Its public `SpawnOptions` exposes `sessionId` but not `outputOffset`; its attach URL therefore cannot resume from the SQL registry's committed byte offset.
- Its public command abstraction does not expose the low-level reconnect lifecycle needed to distinguish transient close codes and replay output from an explicit offset.
- Its WebSocket URL builder places command arguments and environment values in query parameters. These can appear in URL diagnostics or infrastructure logs.

The current connector uses Undici's Node-only WebSocket handshake headers and the documented output-offset attach parameter. It does **not** put model-authored command text in the WebSocket URL: it stages a uniquely named temporary script through the supported `PUT /fs/write` request body, then starts a fixed Bash wrapper that references only the random path. The script attempts to remove itself as its first instruction, and `**/.ed-exec-*.sh` is ignored by Git as a fallback for interrupted staging. The working directory must be writable by the sandbox user for self-removal to succeed. Sprites writes the staged file with mode `0644`; other processes in the same tenant Sprite may briefly be able to read it before it self-deletes, so do not put credentials in command text.

Environment forwarding is deliberately rejected. A separate secret-delivery contract is required before passing arbitrary environment values to an untrusted coding process.

The script upload is a preparation step, not a command start. If it fails or its result is uncertain, the connector refuses to open the WebSocket, so the command is not executed. A hidden orphan file may remain and is ignored by Git. The API documents that a 503 can occur after a write partially or fully completed; the connector does not blindly retry that write.

Decision: do not adopt the SDK's public `SpriteCommand` as the recovery transport unchanged. Use the narrow connector against the documented Sprites 2 WebSocket API, with authenticated upgrade headers, preflight status mapping, bounded handshakes, and explicit output-offset attachment.

Sources reviewed:
- `https://github.com/superfly/sprites-js/blob/main/src/exec.ts`
- `https://github.com/superfly/sprites-js/blob/main/src/websocket.ts`
- `https://docs.fly.io/sprites/api/2026-12-01/websockets/open-an-exec-session`
- `https://docs.fly.io/sprites/api/2026-12-01/websockets/attach-to-an-exec-session`
- `https://docs.fly.io/sprites/api/2026-12-01/filesystem/write-a-file`

## Sprites 2 filesystem transport

The Sprites 2 filesystem surface is not equivalent to a normal POSIX filesystem API. Its documented read/list endpoints are not supported for Sprites 2; the supported HTTP file-write endpoint writes files as root. Do not use that endpoint for ordinary workspace files because root-owned files can become uneditable by the sandbox user.

The current `src/sandbox/sprites/filesystem.ts` adapter therefore uses the process stream for workspace file operations:

- Writes send a bounded binary framing header and file bytes through exec stdin. The fixed shell helper checks real paths against the configured workspace root, rejects symlink escapes, writes to a temporary file owned by the sandbox user, and atomically renames it into place.
- Reads use `realpath` containment checks and base64 over stdout to preserve arbitrary bytes.
- Removal uses `rm`/`rmdir` with parent-directory containment checks; recursive deletion is opt-in.
- The workspace root is required. Lexical path checks are performed before starting a process, and remote realpath checks defend against existing symlink escapes.
- Batch writes are sequential and are not a multi-file transaction. Per-file and aggregate size limits are enforced.

The HTTP `PUT /fs/write` endpoint is reserved for short-lived command-script staging only. That script is written with mode `0644`, references a random path from the fixed WebSocket wrapper, and attempts to unlink itself immediately when execution begins. The working directory must be writable by the sandbox user. These staging files and interrupted atomic-write temporaries are ignored by Git.

## Critical durability boundary

Eve's `SandboxConnection` is a live connection object. Its `spawn()` method can create processes after `start()` has returned, but the provider lifecycle's JSON `state` is returned only by `start()` and is later supplied to `resume()` / lifecycle hooks. The connection contract has no callback for updating that state when a later exec session is created.

Therefore, persisting only the Sprite identity in Eve provider state is insufficient to recover an active command after an Eve worker dies. The exec session ID and last delivered output offset must be written to a shared durable store as part of spawn/stream handling. `ctx.storagePath` is documented only as a host directory the provider may use; it is not a cross-process or cross-deployment durability guarantee and must not be treated as the shared registry.

Migration `0004_sprites_exec_registry.sql` defines a metadata-only registry. It is tenant-scoped through a composite foreign key to `app.agent_sessions`, tracks provider process identity, enforces unique remote exec-session IDs within a tenant, and records a combined stdout/stderr output offset, version, lifecycle state, and expiring attach lease. It excludes command text, environment values, output bytes, credentials, and customer files. CI applies it to an ephemeral PostgreSQL database and runs constraint tests; it has not been applied to Neon. The SQL repository is implemented in `src/db/sprites-exec-registry.ts`.

The process adapter is implemented in `src/sandbox/sprites/exec-process-adapter.ts`. It creates the idempotency record before remote spawn, persists the first `session_info`, claims and renews a fenced attachment lease, streams raw stdout/stderr bytes with bounded backpressure, advances the combined output offset, sends stdin EOF for non-interactive commands, and reconnects after transient socket loss using the saved session ID and offset. `src/sandbox/sprites/websocket-connector.ts` supplies the authenticated Undici WebSocket transport, preflight checks, non-TTY mode, bounded handshake waits, and remote termination. `agent/providers/sprites-sandbox.ts`, wired by `agent/sandbox.ts`, implements the Eve session provider behind the explicit `ENGINEERING_DIRECTOR_SANDBOX_PROVIDER=sprites` switch. The provider registers the tenant-bound Eve session, starts or resumes the exact deterministic Sprite, prepares a workspace, stops compute on idle, deletes the resource on session end, and fences active registry rows during teardown. Fake-transport and provider lifecycle tests cover these contracts; live Sprites verification has not been performed.

Output delivery is at-least-once at the crash boundary: the adapter enqueues bytes before committing the offset to avoid permanent loss. A worker crash between those operations can replay a frame. Eve's current `ReadableStream` contract provides no consumer acknowledgement to make output delivery and offset persistence atomic. Do not claim exactly-once output until a downstream offset/deduplication protocol exists.

Minimum record key: application namespace + Eve session ID + provider process ID. Minimum fields: Sprite ID/name and ownership identity, Sprites exec session ID, process lifecycle state, monotonic stdout/stderr offsets (or a single protocol-defined byte offset), last attach timestamp, and update/version metadata. Records need atomic compare-and-swap or equivalent concurrency control, expiry/reconciliation, and tenant scoping. No raw credentials or customer file contents belong in this registry.

A recovery attempt must atomically claim/reconcile the process record, attach within the 30-second provider window, resume output at the last committed offset, and prove no gaps or duplicates. If the window expired, mark the process lost. Do not claim that the command completed successfully or silently rerun it: rerunning arbitrary commands is not idempotent.

## Eve process-handle limitation

Eve 1.24's `SandboxConnection.spawn()` returns a live process handle that Eve tracks in worker memory, and the provider lifecycle does not persist that handle in its JSON state. The application-owned `run_command` tool now addresses the missing stable invocation identity: it passes `ctx.callId` to the provider's `runDurable` extension, which derives deterministic process/record IDs and a command payload hash. When the same call is attempted again, the provider detects the existing durable record and asks the adapter to resume the recorded process. Unit tests verify same-call identity stability and the resume path with a fake adapter. However, this does not yet prove that Eve will replay the same tool call after a real worker crash, nor that the provider's live process handle and output streams are transparently restored by Eve.

The first-party durable command entry point is implemented in `agent/tools/run_command.ts` and `agent/providers/sprites-sandbox.ts`. The process metadata registry continues to exclude command text, environment values, and output bytes; stdout/stderr chunks are persisted separately in the output ledger and replayed by offset. The remaining recovery gate is an end-to-end fault test proving that Eve replays the same `ctx.callId` after worker loss, that a replacement invocation reattaches within the provider's 30-second window, and that output replay has no unacceptable gaps or duplicates. Until that is verified, describe this as stable-call retry and adapter reattachment support, not proven end-to-end crash-safe execution or exactly-once output.

## Implementation sequence and gates

1. [x] Finish the pure WebSocket frame parser and process adapter state machine; fake-socket tests cover raw bytes, stdin EOF, exit status, transient close, reconnect offsets, duplicate-spawn refusal, backpressure, and cancellation boundaries. [ ] Add fault injection for worker loss between output delivery and offset commit, token refresh, and remote process-tree termination.
2. [x] Define and implement the tenant-scoped SQL registry, atomic offset advancement, attachment leases, and fencing. [ ] Add live PostgreSQL concurrent-worker and stale-lease race tests; CI currently verifies schema constraints and lifecycle fencing.
3. [x] Implement the concrete authenticated Undici WebSocket connector, preflight checks, bounded handshake, output-offset attach, and remote kill request. [ ] Prove cancellation and process-tree termination against a live no-customer-data Sprite.
4. [x] Implement workspace-scoped binary file reads, writes, and removals with stdin transfer, atomic replacement, path containment, symlink/traversal checks, size limits, and explicit recursive-delete semantics. [ ] Run live interruption and permission tests.
5. [x] Implement the Eve provider lifecycle behind an explicit opt-in: tenant registration, stopped provisioning, identity-checked resume, workspace bootstrap, idle stop, end-of-session delete, and process-registry fencing. The provider rejects non-empty prepare resources and per-command environment forwarding until those contracts are implemented safely.
6. [x] Add provider contract tests using Eve's public types and fake control-plane/process dependencies.
7. [ ] Pass the latest complete CI run, including real PostgreSQL migration/constraint tests, platform unit tests, and Android debug APK build.
8. [x] Implement the application-owned `run_command` tool keyed by Eve `ctx.callId`, with deterministic process identity, payload hashing, a separate output ledger, and same-call adapter reattachment. [ ] Verify same-call replay after an actual Eve worker crash, including output replay and reattach-window expiry.
9. [ ] Perform a no-customer-data live Sprite proof, failure injection, security review, and cost/compliance review. Sprites 2's current region/compliance limitations remain a production blocker.
10. [ ] Migrate the separate disposable execution provider and direct model routing before retiring Vercel. Do not enable Sprites by default or remove Vercel until both paths are independently validated.

## Non-goals for the first adapter increment

- No customer repository or secret data.
- No Fly account/token/resource provisioning without explicit user authorization.
- No production provider selection, Vercel removal, or deployment.
- No assumption that a 30-second reattach window is equivalent to durable process execution.
