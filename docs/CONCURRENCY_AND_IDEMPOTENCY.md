# Concurrency, Replay Safety, and Tenant Ownership

## Status

Neon Postgres and Neon Managed Better Auth are connected. The initial application schema migration is committed but not yet applied; the transactional adapter and customer identity verification are not implemented. The current workspace revision counter is only a stale-approval hint. It is not a lock, a quota reservation, or a replay-safety mechanism.

Eve sessions run as durable workflows on Vercel. Completed steps reuse recorded results, but interrupted steps may execute again. A workflow delivery may also be redelivered while an earlier attempt is still running. Eve's `always()` approval policy asks on each tool call, but approval does not prevent duplicate side effects. See the official references below.

## Failure model

The design must assume all of the following:

1. A tool performs an external side effect successfully, then the function stops before the workflow records the result.
2. The interrupted step is retried and performs the same operation again.
3. A delivery is redelivered while the earlier attempt is still running, so both attempts overlap.
4. A function stops before its `finally` block runs. In-memory or session-state mutation counters may never be decremented.
5. The client disconnects after an operation starts and later reconnects or resubmits.
6. Two users or two sessions attempt to access the same logical workspace.
7. A user approves an action, but the workspace changes before execution starts.

## Current risks

- `agent/lib/workspace-revisions.ts` stores a revision and active-mutation count using Eve `defineState.update()`. It is a read/replace state update, not a transactional compare-and-set. Concurrent updates can race, and an interrupted operation can leave the active count stale.
- Agent instructions to issue workspace mutations sequentially reduce ordinary overlap but cannot control workflow redelivery or independently concurrent callers.
- Workspace writes modify the Eve sandbox and update trusted baseline/index state in separate operations. A process interruption can leave the filesystem and metadata out of sync.
- The workspace capacity check measures current filesystem usage before writing. Concurrent writes can both pass the check and exceed the intended aggregate limit.
- Dependency acquisition commits a Vercel Sandbox snapshot before the tool stores its bundle reference in Eve state. If the workflow is interrupted in that gap, a retry can create another snapshot and leave the first one unreferenced. The bounded session-state record is not a durable idempotency ledger.
- The acquisition and install approval prompts bind user consent to inputs, but do not by themselves deduplicate repeated external work.

These are release blockers for concurrent workspace mutation and project execution, not merely documentation concerns.

## Required architecture

### 1. Verified user and tenant identity

Add a provider-neutral identity adapter around a selected, verified end-user identity provider. The adapter must produce a stable subject identifier and, where applicable, a tenant/organization identifier from a verified credential. Never accept user or tenant IDs supplied only in model tool arguments or client-controlled session metadata.

Eve already enforces member-only access on its built-in session read, stream, continue, and control routes. Preserve and rely on that guard rather than duplicating it. The application must authenticate each customer as a distinct Eve user principal and verify tenant membership on every request. Use a tenant-scoped principal identity derived from the durable user+tenant membership, while preserving the global user ID as the principal subject and the verified tenant ID as an attribute. This ensures the same human operating in two organizations is not treated as the same session member across tenants. For custom routes and workspace/resource lookups, persist tenant ownership and include tenant scope in every database predicate. A session ID is an identifier, not an authorization credential. Cross-tenant lookups must not reveal whether another tenant's resource exists.

Keep Vercel OIDC service authentication separate from visitor authentication. Service-to-service callers and end users are different principals with different permissions. Vercel Passport is an option for protected internal applications but currently requires a Vercel Enterprise plan; do not make it a prerequisite for this public product. Vercel's Eve guidance supports a custom `AuthFn` for an application's own users. The implementation should verify the application's existing signed session/token and map its issuer, global subject, and verified tenant membership to an Eve user principal. Eve's built-in member check then protects its session routes. A separate application ownership table is still required for workspace and other resources. Do not trust email addresses or browser-supplied IDs as the stable principal key. The proposed provider pairing and runtime constraints are recorded in docs/ADR-0001-IDENTITY-AND-STORAGE.md.

### 2. Transactional operation ledger

Use PostgreSQL or an equivalent transactional datastore as the authority for ownership, workspace coordination, idempotency, approvals, quotas, and audit events. Eve session state may cache convenient conversational state, but it must not be the source of truth for these guarantees.

Each consequential operation receives a stable operation ID before its first side effect. Store at least:

- tenant ID, authenticated subject ID, session ID, workspace ID;
- operation ID and canonical action-payload hash;
- operation kind, target repository and immutable commit where relevant;
- approval record ID and the exact approved action hash;
- status: `pending`, `running`, `succeeded`, `failed`, `cancelled`, or `needs_reconciliation`;
- monotonic fencing token, attempt count, timestamps, and bounded result/artifact references.

Enforce a unique constraint on `(tenant_id, workspace_id, operation_id)`. A retry with the same operation ID and same payload hash must return or reconcile the existing operation. Reusing the ID with a different payload hash must fail closed. Use stable business operation IDs across separate workflow runs when the intent is the same; a workflow step ID alone only deduplicates retries of that step.

### 3. Serialized workspace writer

Represent each workspace with a durable row containing its current revision, next fencing token, active operation, lease expiry, and last durable checkpoint.

Acquire the writer using a database transaction and row-level lock or an equivalent atomic conditional update. Never implement the lock with `defineState.update()`, process memory, or a best-effort Redis check-then-set.

A lease alone is insufficient: an old worker may continue after its lease expires. Every mutation must carry a monotonically increasing fencing token. Only one writer actor may hold the sandbox handle. If a lease expires while the previous actor's termination cannot be proven, quarantine and stop/recreate the workspace from its last known-good checkpoint before granting a new writer. Do not let a stale actor continue writing to a sandbox now owned by a newer actor.

Route all filesystem mutations, staging, baseline/index updates, and snapshot barriers through this serialized writer. Make same-operation retries idempotent and reconcile filesystem state with trusted metadata before marking an operation complete.

### 4. Immutable execution snapshots

Do not execute directly from a mutable workspace while writes may occur.

Execution must request a snapshot barrier from the workspace writer. The writer waits for prior mutations to complete, blocks new mutations for the short capture window, captures a complete immutable file manifest and content digest at revision N, then releases the workspace. The execution VM receives only that immutable snapshot. The approval must bind to the snapshot digest, repository, commit provenance, tool/command, dependency bundle ID, and resource limits.

If any bound input changes, require new approval. Recheck the snapshot identity immediately before execution. This avoids relying on a revision counter sampled before an asynchronous file-by-file copy.

### 5. Idempotent external resources

- **Sandbox writes:** use operation IDs and deterministic path/content hashes. On retry, inspect the expected file digest and either return the prior success or safely complete the same write.
- **GitHub staging:** bind to immutable commit and path; reconcile the target file digest and trusted baseline record before retrying.
- **Dependency acquisition:** derive a stable acquisition operation ID from tenant/workspace, approved plan, and approval record. Persist the intent before snapshot creation. Store the committed snapshot reference atomically with the operation result where possible. If snapshot creation succeeds but recording fails, reconcile by operation metadata or clean up the orphan before retrying.
- **Execution:** bind each run to an immutable snapshot and operation ID. Repeated requests must return the existing run result or an explicit reconciliation state, not silently create duplicate billable sandboxes.
- **Cancellation:** persist the cancellation request and final resource state. Cancellation is not proof that an external sandbox stopped; verify cleanup before releasing concurrency reservations.

### 6. Atomic quotas and audit

Reserve per-tenant and per-user concurrency, storage, package-download, sandbox-runtime, and spend budgets transactionally before starting billable work. Release reservations only after the operation reaches a verified terminal state. Keep bounded output and resource evidence in durable audit records.

Record approval requested, approved/denied, operation started, side effect committed, cleanup confirmed, and final result as separate events. Do not log credentials or unbounded project output.

## Required verification before enabling concurrent execution

- Many simultaneous mutation requests for one workspace produce exactly one active writer.
- Requests for different workspaces do not block each other unnecessarily.
- A repeated operation ID with the same payload returns one logical result and causes no duplicate side effect.
- Reusing an operation ID with a changed payload is rejected.
- Inject a crash after each external side effect but before result persistence; recovery reconciles rather than duplicates.
- Expire a lease while an old worker is paused; the stale fencing token cannot mutate the workspace.
- Interrupt a mutation before cleanup; recovery does not rely on a `finally` block having run.
- Snapshot capture cannot contain a partial write or omit a completed write.
- A mutation after approval invalidates the approval-bound snapshot.
- A user who belongs to two tenants cannot use a session created under tenant A while presenting tenant B; Eve's member check must reject the tenant-scoped principal, including stream, resume, cancel, and approval responses.
- Revoked tenant membership is rejected on the next authenticated request.
- Cross-tenant custom workspace/resource reads and writes are denied by tenant-scoped database predicates.
- Concurrent quota reservations cannot exceed configured tenant limits.
- Run these tests against the actual transactional datastore and hosted workflow runtime, not only synchronous mocks.

## Implementation sequence

1. Connect Neon Postgres and Neon Managed Better Auth through the Vercel Marketplace; confirm plan, region, branch mapping, backup, retention, and operational ownership.
2. Review and apply `db/migrations/0001_application_foundation.sql` through a controlled migration runner. This migration is committed but has not yet been applied.
3. Implement a transactional database adapter and integration tests against Neon for tenant membership, operation claims, fencing, idempotency, and recovery.
4. Verify Managed Better Auth JWT claims, JWKS validation, tenant switching, and membership revocation before replacing the fail-closed customer-auth placeholder.
5. Move workspace mutation and snapshot capture behind the serialized writer.
6. Bind approval and execution to immutable snapshots and operation IDs.
6. Map verified Better Auth identities to tenant-scoped Eve principals; preserve Eve's built-in session-member guard and enforce tenant ownership on custom routes and workspace/resource queries.
7. Run hosted fault-injection and cross-tenant authorization tests.
8. Only then enable concurrent workspace operations or broaden project execution.

Until these criteria pass, keep the current prototype behind its existing service-level access boundary. Do not expose it as a public multi-user coding service.

## References

- [Eve on Vercel: durable sessions, retries, approvals, and custom AuthFn guidance](https://vercel.com/docs/frameworks/agents/eve)
- [Vercel Passport availability and identity verification](https://vercel.com/docs/passport)
- [Auth.js versus Passport for application sessions](https://domains.vercel.com/docs/connect/frameworks/authjs)
- [Running Eve agents durably on Vercel](https://examples.vercel.com/docs/agent-harnesses/eve)
- [Vercel Workflows: durable steps and replay](https://vercel.com/docs/workflows)
- [Vercel Knowledge Base: making external actions safe to retry](https://changelog.vercel.com/kb/guide/durable-ai-agents)

## Implemented database claim primitive (not yet enabled in tools)

`src/db/operations.ts` now contains transaction-scoped `claimOperation`, `renewOperationLease`, and `completeOperation` primitives:

- Locks the active tenant membership for the duration of the transaction and rejects viewer-role callers.
- Locks the tenant-owned workspace row before checking the operation key, so competing claims for one workspace serialize.
- Enforces the tenant/workspace idempotency key and rejects reuse with a different payload hash or approval.
- Locks the approval record and requires an unexpired approval whose action hash matches the operation payload hash.
- Allocates the next monotonic fencing token and writes the workspace lease and operation record in the same transaction.
- Returns an existing running/terminal state on replay without handing a second worker the active fencing token.
- Quarantines a workspace when a lease has expired instead of automatically assigning a new writer. An old worker may still be alive outside the database.
- Records operation-claim, completion, and quarantine audit events.
- Renews only a still-live lease without changing its fencing token; an expired lease cannot be revived.
- Binds lease renewal and completion to the operation's initiating user, preventing another member of the same tenant from finalizing a guessed operation ID and fencing token.
- Completes only the operation that still owns the workspace pointer with the exact fencing token; completion, workspace release, quota finalization, and audit insertion commit atomically.

The primitive is unit-tested with a mocked transaction client and the migration is exercised against PostgreSQL 17 in CI. It is not yet wired into the workspace tools. The lifecycle primitives are unit-tested with a mocked transaction client, but are not yet wired into workspace tools. Stale-fence checks at every workspace mutation/snapshot sink, quota reservation before work begins, durable recovery/reconciliation, and live concurrency tests remain required before concurrent project execution is safe. No live Neon test has been performed and the migration remains unapplied to Neon.

