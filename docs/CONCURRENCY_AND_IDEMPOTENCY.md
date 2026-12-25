# Concurrency, Replay Safety, and Tenant Ownership

## Current implementation status

Neon Postgres and Neon Managed Better Auth are connected. Migrations `0001_application_foundation.sql` through `0009_sprites_exec_termination_outbox.sql` are committed, and the guarded migration runner is implemented, but no application migration has been applied to the connected Neon Preview project. Read-only inspection on 2026-12-23 found only the provider-owned `neon_auth` schema; `app.schema_migrations` and application tables are absent. CI uses disposable PostgreSQL and does not prove live Neon readiness.

The application has a request-scoped transactional database adapter and a customer AuthFn. It verifies Neon Managed Better Auth EdDSA JWTs against the configured JWKS, issuer, and audience; resolves active tenant membership; derives a tenant-scoped Eve principal; and enforces workspace selection and membership. Eve's built-in session-member guard remains enabled. The browser sign-up/sign-in and API flows are implemented, but live browser authentication, cookie/JWT transport, key rotation, and hosted Eve session behavior have not yet been verified end to end.

Workspace file writes and GitHub staging use the durable PostgreSQL operation ledger. The operation claim locks the tenant-owned workspace row, binds an idempotency key to a canonical payload hash, allocates a monotonic fencing token, and records a lease and audit event. Successful/failed completion is bound to the initiating user and current fencing token. Terminal retries return the stored result; conflicting payload reuse is rejected; expired leases are quarantined rather than silently reassigned.

Approved Node test and npm install tools read both the session-local workspace revision and the durable database revision. They verify the approved durable revision and hold a shared workspace-row lock while collecting the complete in-memory file snapshot. Workspace writers require the corresponding durable operation claim, so they cannot mutate the workspace during snapshot collection. The isolated runner receives only that immutable snapshot after the database lock is released.

The Eve `defineState` revision remains a useful per-session change detector, but it is not a distributed lock. Cross-session correctness is provided by the durable database operation and row-lock protocol, not by session state.

## Remaining release blockers

The implementation is materially safer, but it is not yet ready to expose as an unrestricted public multi-user coding service:

- The operation ledger is wired into workspace writes and staging, but not every external side effect. Dependency bundle acquisition still has a snapshot-commit-to-reference persistence gap; retries can leave orphan snapshots.
- npm bundle acquisition, offline installation, and isolated test execution do not yet share a complete durable operation/reconciliation ledger. Human approval is not a substitute for idempotency.
- Artifact references are temporary Vercel snapshots, not a durable artifact registry. Durable reconciliation and garbage collection are missing.
- Account-level and tenant-level quotas are not atomically reserved before billable work. Current workspace file-count/size checks are bounded safeguards, not a complete provider-enforced multi-tenant budget.
- A disposable test VM has a 64 GB ephemeral disk; the current execution boundary does not enforce a smaller disk quota for untrusted tests.
- Live concurrent PostgreSQL/Neon fault-injection tests have not yet proven writer exclusion, lease expiry, fencing, replay, cancellation, and snapshot consistency under real overlapping workflows.
- Hosted Vercel microVM execution, real npm CLI acquisition, and the complete dependency install/test flow still need live verification.
- Real customer sign-in, tenant switching, membership revocation, and workspace selection need browser-level end-to-end verification.

## Failure model

The design must assume all of the following:

1. A tool performs an external side effect successfully, then stops before the workflow records the result.
2. The interrupted step is retried and may perform the same operation again.
3. A delivery is redelivered while an earlier attempt is still running, so both attempts may overlap.
4. A function stops before its `finally` block runs. In-memory or session-state counters may never be decremented.
5. The client disconnects after an operation starts and later reconnects or resubmits.
6. Two users or two sessions attempt to access the same logical workspace.
7. A user approves an action, but the workspace changes before execution starts.
8. A lease expires while the original worker or sandbox may still be alive.

## Required architecture and invariants

### 1. Verified identity and tenant ownership

- Derive user identity only from a verified Neon Managed Better Auth credential.
- Resolve tenant membership from the application-owned database on every authenticated request.
- Derive the Eve principal as `tenantId:userSubject`; never trust tenant, user, workspace, or session identifiers supplied in model arguments.
- Keep Vercel OIDC service callers separate from end-user principals.
- Preserve Eve's built-in member-only guard for session read, stream, continue, and control routes.
- Include tenant scope in every application-owned database predicate. A session ID is an identifier, not an authorization credential.
- Re-check membership and role inside the same transaction as protected workspace operations. A browser-supplied tenant/workspace header may select an existing authorized resource; it never grants access.

### 2. Durable workspace operation ledger

Every workspace mutation must claim a durable operation before its first side effect. The claim must bind:

- tenant, verified subject, Eve session, and workspace;
- stable operation key and canonical action-payload hash;
- operation kind and repository/path/content identity;
- approval record and exact approved action hash when approval is required;
- status, attempt count, timestamps, lease expiry, and monotonic fencing token.

The database enforces workspace-level serialization and idempotency. Reusing an operation key with a different payload must fail closed. A retry with the same key and payload must return the existing result or an explicit reconciliation state, never hand a second worker the same active fencing token.

Only a writer holding the current lease and fencing token may mutate workspace files or trusted staging metadata. Expired leases are quarantined; do not silently grant a new writer while an old actor may still be active. Reconcile or recreate the sandbox from a known-good checkpoint before resuming.

### 3. Immutable execution snapshots

Do not execute directly from a mutable workspace while writes may occur.

- Read the exact durable revision covered by approval.
- Acquire a shared workspace-row lock and verify that the revision still matches and no active/expired operation lease needs reconciliation.
- Collect the complete bounded file snapshot while the lock is held.
- Release the lock only after the immutable in-memory snapshot is complete.
- Execute only that snapshot in the disposable isolated VM.
- Bind approval to repository, commit provenance, durable workspace revision, snapshot content, tool/command, dependency bundle, and resource limits.

Any changed input requires fresh approval. Session-local revision checks supplement, but never replace, the durable revision and lock.

### 4. Idempotent external resources

The following work still needs durable operation identity and reconciliation:

- **Dependency acquisition:** persist intent before creating a Vercel snapshot. Reconcile or delete an orphan if snapshot creation succeeds but reference persistence fails.
- **Dependency installation:** bind each attempt to the approved immutable bundle and workspace snapshot; retries must not silently create duplicate billable work.
- **Execution:** persist run identity and terminal result; repeated requests must return the existing result or explicit reconciliation state.
- **Cancellation:** verify that the external sandbox stopped before releasing concurrency reservations.
- **GitHub staging:** bind to immutable commit, path, content digest, operation key, and trusted baseline; reconcile after interruption.

### 5. Atomic quotas and audit

Reserve per-tenant and per-user concurrency, storage, package-download, sandbox-runtime, and spend budgets transactionally before starting billable work. Release reservations only after verified terminal completion or confirmed cleanup. Workspace-local file caps do not replace account-level quota enforcement.

Record approval requested, approval decision, operation claim, side effect committed, cleanup confirmed, and final result as separate audit events. Never log credentials or unbounded project output.

## Required verification before public multi-user release

- Simultaneous writes to one workspace produce exactly one active writer.
- Different workspaces do not block each other unnecessarily.
- Same operation key and payload returns one logical result without duplicate side effects.
- Reusing an operation key with a changed payload is rejected.
- Inject a crash after every external side effect but before result persistence; recovery reconciles instead of duplicating.
- Expire a lease while an old worker is paused; the stale fencing token cannot mutate the workspace.
- Interrupt a mutation before cleanup; recovery does not rely on `finally`.
- Snapshot capture cannot contain a partial write or omit a completed write.
- A mutation after approval invalidates the approval-bound snapshot.
- A user in two tenants cannot use a session created under tenant A while presenting tenant B.
- Revoked tenant membership is rejected on the next authenticated request.
- Cross-tenant workspace reads and writes are denied by tenant-scoped database predicates.
- Concurrent quota reservations cannot exceed configured tenant/account limits.
- Run concurrency, replay, cancellation, and fault-injection tests against PostgreSQL/Neon and the hosted workflow runtime, not only synchronous mocks.

## Implementation sequence

1. **Partially completed:** connect Neon Managed Better Auth and Neon Postgres; commit the application schema and guarded migration runner. **Remaining:** verify the exact Preview target and apply migrations only after explicit authorization, then verify schema and checksums read-only.
2. **Completed in code and CI:** transactional database adapter, tenant-scoped identity, durable workspace operation ledger, fencing leases, and audit events.
3. **Completed in code and unit tests:** durable workspace revisions, approved snapshot row-lock barrier, immutable test/install snapshots, and stale-approval rejection.
4. **Remaining:** live Neon concurrency/fault-injection verification and browser sign-in/session tests.
5. **Remaining:** durable artifact registry, snapshot reconciliation/garbage collection, and operation-ledger coverage for bundle acquisition, install, execution, and cancellation.
6. **Remaining:** atomic account-level quotas and stronger disk/resource enforcement.
7. **Remaining:** complete independent security review before enabling unrestricted public multi-user access.

Until the remaining release gates pass, keep the service behind its existing authentication and approval boundaries. Do not describe the current implementation as fully production-ready.

## References

- [Eve on Vercel: durable sessions, retries, approvals, and custom AuthFn guidance](https://vercel.com/docs/frameworks/agents/eve)
- [Vercel Passport availability and identity verification](https://vercel.com/docs/passport)
- [Auth.js versus Passport for application sessions](https://domains.vercel.com/docs/connect/frameworks/authjs)
- [Running Eve agents durably on Vercel](https://examples.vercel.com/docs/agent-harnesses/eve)
- [Vercel Workflows: durable steps and replay](https://vercel.com/docs/workflows)
- [Vercel Knowledge Base: making external actions safe to retry](https://changelog.vercel.com/kb/guide/durable-ai-agents)
