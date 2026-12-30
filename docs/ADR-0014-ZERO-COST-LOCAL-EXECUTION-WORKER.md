# ADR-0014: Zero-Cost Paired Local Execution Worker

- Status: In progress. Implemented: strict job/result schemas; Ed25519 request signing and verification; route/body binding and clock-window checks; forced-RLS worker registry and replay-nonce tables; signed heartbeat; owner/admin worker listing and pause/resume/revoke; and a short-lived, tenant/workspace/actor/key-bound proof-of-possession pairing challenge flow. Pairing challenges are persisted, expire within five minutes, are consumed under a row lock, and register a worker only after a valid Ed25519 signature from the corresponding private key. The former direct public-key registration endpoint now returns 410, closing that bypass. Challenge issuance and successful pairing are audited. CI now applies migration 0019 and runs its privilege/RLS contract test. Implemented after migration 0020: signed claim endpoint; row-locked active-worker validation; queued-job selection with `FOR UPDATE SKIP LOCKED`; 15-second initial lease; separate maximum runtime; monotonic fencing/attempt counters; and database-enforced immutable job/attempt identity, bounded lease renewal and result-backed terminal transitions. Claim returns a typed job bound to an exact committed snapshot. Implemented after migration 0020: signed lease-renewal endpoint capped by the immutable total-runtime ceiling; signed result endpoint with strict schema validation; atomic immutable result insertion followed by fenced attempt/job completion; stale worker, attempt, snapshot and fencing rejection; and a signed snapshot-transfer endpoint that re-loads and verifies the exact committed archive before returning bytes. Paused workers may authenticate to report an existing attempt, while claim and lease renewal remain active-worker-only. Implemented after migration 0020: bounded expired-lease recovery runs during authenticated worker polling, finalizes the old attempt before requeue, advances only on a later claim, audits recovery, and terminally cancels jobs that exhaust their retry budget. Implemented after the signed worker API: a typed HTTP client that signs each request, rejects redirects and non-HTTPS origins, bounds response bytes, validates job/result schemas, and verifies downloaded snapshot size, digest, ID and revision. Implemented in source, not yet verified on a real Linux host: explicit-start worker polling/heartbeat/claim/lease-renewal/snapshot/result loop; operator-stop propagation into active execution; and a digest-pinned Docker OCI runner with network disabled, read-only root, non-root UID, dropped capabilities, no-new-privileges, CPU/memory/process limits, bounded output, timeout and container/workspace cleanup. Unit tests cover graceful stop, lease-loss behavior, cleanup paths, bounded exponential retry for transient network/HTTP transport failures, and ensure snapshot API transport errors never become false terminal `blocked` results; authentication, authorization, schema, and other unexpected errors remain fail-closed. Verification update (2026-12-30): exact current PR #48 head `48e65e277208a7530ff2cc7f4e74c5c5858af0dc` passed GitHub CI run `52788176126` and desktop/mobile E2E run `52788176108`. The CI suite includes worker pairing, signed API, database helper, OCI runner, route, migration, and RLS contract tests. This is automated test evidence only; it does not prove a real Linux/WSL2 daemon/image run, full queue-to-result operation on a user's host, or control-interface acceptance. Those remain outstanding. Implemented after the local worker loop: explicit owner/admin approval creates a short-lived, one-use execution grant bound to the exact task, capability, committed snapshot ID, archive digest and workspace revision. The grant can be revoked by its approving actor until consumed. A database trigger and insert RLS policy reject worker jobs without a consumed, unrevoked grant matching the job's task, capability, exact snapshot provenance and approving actor. Grant ID and actor provenance are immutable and unique to one job. The migration also cancels pre-existing ungranted queued/leased jobs and expires their active attempts; the claim query independently fails closed on ungranted rows. The owner/admin enqueue API consumes the grant and queues only the approved task/snapshot pair, with durable grant, revocation and queue audit events. Still not implemented: secure local key-file lifecycle and pairing CLI, concurrency/rate limits, actual host/daemon/image validation, full queue-to-result E2E, and control-interface integration.
- Date: 2026-12-29

## Context

Apprentice needs to run trustworthy verification for workspace changes without using metered hosted sandboxes. The application already has durable workspace operations, leases, fencing tokens, tenant-scoped database transactions, and a free in-process JustBash sandbox. JustBash is useful for constrained shell-like interaction, but it is not a native Node.js runtime and cannot prove that a real project test suite passes.

A local worker can supply compute from a machine the user explicitly controls. It must not become a remote shell, a tunnel into the user's LAN, or a route around the zero-spend and approval policies.

## Decision direction

Build an opt-in, paired worker that initiates outbound HTTPS connections to Apprentice and executes only typed, policy-approved jobs in a local isolated runtime. The first supported job should be a dependency-free Node.js test run against an immutable workspace snapshot. It must not accept arbitrary shell commands.

The worker is an execution provider, not an authorization authority. Apprentice remains the source of task grants, workspace scope, action policy, operation state, and user-visible control.

## Trust and pairing

1. Pairing begins only from an authenticated Apprentice user action in the control interface.
2. The worker generates an Ed25519 key pair locally. The private key remains on that machine and is never uploaded.
3. Apprentice issues a short-lived, single-use pairing challenge bound to the authenticated actor, tenant, requested workspace scope, and expiry. Pairing completes only after proof of possession of the private key.
4. The server stores the public key, owner, tenant, allowed workspace scope, worker capabilities, creation time, and revocation state. The user can inspect and revoke each worker.
5. Every worker poll, heartbeat, claim acknowledgement, and result submission is signed. Requests include a bounded timestamp plus a unique request ID and nonce. The heartbeat, claim, lease-renewal, snapshot-transfer and result routes invoke durable helpers after Ed25519 verification. Signatures cover the HTTP method, canonical path, body digest, worker identity, and request identity.
6. Worker credentials never grant workspace membership, build authorization, approval, GitHub write access, production access, or permission to initiate tasks. A worker can claim only a job already authorized and queued by Apprentice.
7. Revocation prevents new claims immediately. Existing leases are cancelled or allowed to expire under a documented stop policy; stale workers cannot commit results after a newer fencing token exists.

## Job contract

The initial protocol supports one capability only: `node_builtin_tests`.

The protocol is intentionally extensible only through reviewed, typed capabilities. Daedala is a planned local-worker specialist capability for procedural 3D and physics simulation; it must not be implemented as arbitrary MCP pass-through or a generic shell. Its separate security, trust, runtime and acceptance requirements are recorded in `docs/DAEDALA-INTEGRATION.md`. Until the local worker and isolation runner are complete, Daedala is a product commitment and architecture decision, not an available Apprentice tool.

A job contains:
- Protocol version and unique job/attempt IDs.
- Tenant, workspace, and authorized task identifiers.
- Exact workspace revision and repository commit, where available.
- Exact immutable committed workspace snapshot ID, byte count, file count, and SHA-256 digest; queue insertion must prove that all metadata matches the referenced committed snapshot.
- Fixed test capability and fixed command semantics. The worker does not accept a model-supplied command, shell fragment, executable path, environment variable, or arbitrary arguments.
- Lease expiry, heartbeat interval, maximum wall time, and bounded resource limits.
- Cancellation identity and fencing token.

The first capability runs only Node's built-in test runner against a dependency-free snapshot. It does not run package scripts, install dependencies, download packages, invoke arbitrary shell commands, or access the network. Unsupported projects return a structured `blocked` result rather than silently widening capability.

## Local isolation requirements

The worker must fail closed unless it can provision an isolated runtime that satisfies all of these requirements:

- No network namespace/connectivity for the job container.
- No host home directory, credential store, SSH agent, Docker socket, application secrets, or arbitrary host filesystem mounts.
- Snapshot is copied into a fresh per-attempt temporary workspace; the job cannot modify the original repository checkout.
- Non-root execution, read-only base filesystem, dropped Linux capabilities, no-new-privileges, bounded memory/CPU/process count, and a hard wall-clock timeout.
- Explicitly bounded stdout/stderr and artifact sizes. Output is treated as untrusted data.
- Job container is destroyed after completion, cancellation, timeout, or worker restart. Temporary snapshot and output files are removed according to a bounded cleanup policy.
- Runtime and isolation mode are reported as worker capabilities. If the required isolation is unavailable, the worker refuses the job.

An OCI runtime such as Docker or Podman may be an implementation option, but its daemon is a privileged host component. The worker must not mount the daemon socket into the job. The threat model and supported Windows/WSL2/Linux configurations must be tested before claiming strong isolation. A plain child process on the host is not an acceptable isolation fallback.

## Lease, recovery, and result integrity

- The server owns the durable job state machine. Worker state is advisory.
- Claims are atomic and idempotent. A worker may receive a job more than once; job and attempt IDs make retries explicit.
- A short renewable lease is bound to the worker identity and a monotonically increasing fencing token. The initial lease is shorter than the separate total-runtime ceiling; heartbeat renewal may extend it only up to `lease_started_at + max_runtime_ms`.
- Heartbeats renew only the current lease. Expired leases are not silently reassigned while an old worker may still be executing; the operation enters reconciliation or cancellation handling.
- Results are accepted only from the currently leased worker with the current fencing token, valid signature, matching attempt ID, and unexpired lease.
- The worker reports status, exit code, duration, bounded output, runtime identity, snapshot digest, and artifact digests. The server independently validates every field and digest.
- A lost worker, invalid signature, stale result, output overflow, or failed cleanup produces a durable failure/blocked event. It never becomes a success by timeout.
- Results and audit events are tenant-scoped and append-only by application policy. Raw secrets and full user conversation text are never included.

## Control interface

The user must be able to:
- Pair, inspect, pause, resume, and revoke a worker.
- See its machine label, last heartbeat, runtime/isolation capability, active job, and recent results.
- Stop a running job and see whether cancellation was acknowledged.
- Restrict a worker to selected workspaces and capabilities.
- See clear blocked states when the machine is offline, lacks a supported runtime, or cannot meet resource limits.

A worker may run only while the user has explicitly enabled it. It must not silently start on boot or expand to other workspaces.

## Zero-cost and authority constraints

- No hosted sandbox, metered inference, paid queue, paid tunnel, or paid infrastructure is introduced.
- Worker execution consumes the user's own machine resources. This is not cost-free in electricity, bandwidth, or hardware wear; it is zero out-of-pocket service spend.
- The existing hard metered-execution deny remains authoritative. Pairing a worker does not change it.
- No automatic dependency installation, external network access, publishing, merging, deployment, credential changes, production database operations, or destructive host actions.
- Self-repair grants remain task-scoped and exact-target-file scoped for writes. Test execution is a distinct typed capability and must be granted by the trusted task policy, not inferred from worker availability.

## Required implementation sequence

1. [Implemented foundation] Define and adversarially test the versioned job/result schemas and canonical Ed25519 request-signature format. The pure helpers reject unknown job fields, arbitrary command/environment injection, invalid routes, altered bodies, stale timestamps, and malformed signatures. Signed heartbeat requests consume nonces and request IDs atomically in durable storage before the endpoint reports acceptance.
2. [Partially implemented] Add durable worker registration, revocation, request-replay records, and forced-RLS job/attempt/result tables. Remaining: broader concurrency/recovery integration tests and audit coverage for every job transition.
3. [Partially implemented] Add authenticated workspace worker management, signed heartbeat, proof-of-possession pairing, claim, lease renewal, snapshot transfer and result submission. Remaining: rate/concurrency limits and end-to-end orchestration integration.
4. [Partially implemented] Implement the signed worker HTTP client and explicit-start daemon loop, including stop propagation and bounded exponential retry for transient transport failures. The daemon retries transient result-acknowledgement failures while continuing lease renewal. Result submission is idempotent for an exact replay after a lost acknowledgement, using the immutable attempt result digest to return the original result ID without duplicating evidence. Remaining: local key storage/pairing CLI, revocation checks, and host lifecycle management.
5. [Implemented in source, validation pending] Implement the digest-pinned OCI runner for dependency-free Node tests. Validate Docker/daemon/image availability and isolation on each supported host platform before enabling it.
6. [Partially implemented] Add an authorized task-to-job enqueue path (owner/admin API and idempotent database helper). Task-specific grants now bind the exact task-content digest and fixed `node_builtin_tests` capability, require owner/admin approval, expire within 15 minutes by default, are consumed once in the enqueue transaction, produce an audit event, and are enforced by a database trigger on every new job. An owner/admin can revoke an unused grant through an audited endpoint, and only the original approving user may revoke it. Remaining: grant UI and trusted self-repair lifecycle integration. Keep all other execution tools blocked under the $0 policy.
7. Add exact-head CI, protocol fuzz tests, replay/signature tests, stale-fence tests, tenant-isolation tests, cancellation/restart tests, and end-to-end pairing-to-result tests.
8. Only after those gates pass may the control interface expose the worker as available.

## Acceptance criteria

- A worker cannot claim or create work without an authenticated user-created task, explicit owner/admin task-and-snapshot execution grant, and server-side authorization.
- A copied or replayed request cannot impersonate the paired worker or submit a stale result.
- A compromised job cannot access the host checkout, home directory, credentials, daemon socket, LAN, or public network.
- A job can execute only the fixed capability granted by Apprentice.
- A stopped/revoked worker cannot claim new work; stale workers cannot overwrite newer operation state.
- Tenant A cannot read, claim, heartbeat, or submit results for Tenant B.
- A project with dependencies, an unsupported runtime, or an isolation failure is blocked rather than run unsafely.
- No paid service or metered execution path is enabled.
