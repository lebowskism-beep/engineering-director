# Axiom Runtime Mailbox: Implementation Contract

Status: implementation contract. See section 17 for implemented code and remaining acceptance.

Target baseline: `engineering-director` commit `704ff3ba32da77a49d82e597f22baef96c391ea8` (migrations 0001-0031).

## 1. Scope and trust boundaries

This workstream provides a durable, authenticated communication channel between an independently running Axiom runtime and Nova. It does not grant Axiom repository, shell, task-dispatch, worker-management, publication, merge, deployment, production, or destructive authority.

The operator remains the authority for runtime registration, workspace binding, capability grants, revocation, and any later execution authorization.

Axiom is an HTTP machine client. It must not receive a PostgreSQL URL, application OAuth token, Neon credential, database context-signing key, or Vercel deployment secret.

Trust flow:

1. Operator pairs an Axiom runtime public key and approves an exact runtime/workspace messaging grant.
2. Axiom signs a canonical, domain-separated HTTPS request using its private Ed25519 key.
3. The API verifies the registered runtime/key, signature, timestamp, nonce/request ID, exact workspace grant, status and limits.
4. The API uses a dedicated server-side `DATABASE_AXIOM_URL` login. That login can execute only narrowly scoped mailbox functions.
5. Database functions independently enforce the live runtime/workspace grant and message constraints. They do not trust caller-supplied tenant/workspace identity without resolving it against the registered runtime grant.
6. The API returns bounded message IDs and delivery state. It never returns database credentials or internal signing material.

## 2. Separate database principal, not a new human context

Do not add an Axiom branch to the existing `verified_context()` function used by `ed_runtime`. Migration 0014's human context model and broad runtime DML grants are intentionally separate from machine identity. A new context kind on that shared path risks widening every application call site using `ed_runtime`.

Create a dedicated role pair:

- `ed_axiom_mailbox_owner`: NOLOGIN, non-superuser, no createdb/createrole, no BYPASSRLS. Owns only Axiom mailbox tables and narrowly scoped functions.
- `ed_axiom_runtime`: NOLOGIN, non-superuser, no createdb/createrole, no BYPASSRLS. Receives EXECUTE only on approved mailbox functions. No direct table privileges.
- `ed_axiom_login`: LOGIN, non-superuser, no createdb/createrole, no BYPASSRLS. Inherits only `ed_axiom_runtime`. Must not be a member of `ed_runtime`, `ed_worker_runtime`, any owner/verifier/key-owner role, or a privileged migration role.

The machine roles and private schema are provisioned separately by a privileged PostgreSQL role administrator before migrations 0032/0035, using `db/provision/axiom-mailbox-roles.sql`. Run the provisioner against **each target database** (not merely the cluster's default database), because PostgreSQL schemas and database privileges are database-local:

```sh
psql "$TARGET_DATABASE_URL" -X -v ON_ERROR_STOP=1 \
  -v migration_role=engineering_director \
  -f db/provision/axiom-mailbox-roles.sql
```

The provisioner normalizes role attributes, removes all existing membership edges touching the machine roles, and installs only these edges: the designated schema migration login receives SET-only membership in `ed_axiom_mailbox_owner` (`INHERIT FALSE`, `SET TRUE`, no `ADMIN OPTION`); `ed_axiom_login` inherits only `ed_axiom_runtime`; and `ed_nova_mailbox_login` inherits only `ed_nova_mailbox_runtime`. Neither machine runtime role is a member of another role, and neither machine login can assume an owner role or the other runtime.

The provisioner also creates `axiom_private` in that database with `ed_axiom_mailbox_owner` as schema owner. Migration 0032 verifies this ownership before creating mailbox objects. Neither the mailbox owner nor either runtime login receives database-level `CREATE`; the owner can create objects only inside its owned schema. The restricted CI harness runs the provisioner separately against both disposable databases and asserts the owner has no database-level CREATE privilege. Migrations validate this graph and fail closed; they do not create roles, repair membership drift, or silently elevate the migration caller.

The provisioner does not set or print login passwords. Runtime database credentials are provisioned out of band and remain server-side. The login password is never stored in source control, migration SQL, logs, diagnostics, pairing payloads, or Axiom's host environment. Re-running the provisioner resets role attributes and membership edges to the declared graph, so it is a privileged security-state operation and must be run only with the intended migration identity.

The dedicated login must not have USAGE/CREATE on privileged schemas or direct SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on application, key, workspace, task, worker, OAuth, or audit tables. It must not be able to SET ROLE into any other role.

## 3. Data model

Use a dedicated schema such as `axiom_private`, inaccessible to PUBLIC and ordinary application roles. Keep all rows tenant/workspace-bound and use restrictive constraints, foreign keys, and indexes.

Required conceptual records:

- Runtime registry: stable runtime UUID, status, created/approved/revoked timestamps, non-secret display label, version/capability metadata, last-seen timestamp.
- Runtime keys: runtime UUID, key ID/generation, Ed25519 public key, status, created/retired/revoked timestamps, and a unique per-runtime public-key fingerprint. A runtime can never reuse a prior fingerprint under a new key ID, including after retirement or revocation. Private keys never enter the database.
- Workspace grants: runtime UUID, tenant UUID, workspace UUID, capability limited initially to `mailbox.send`, `mailbox.receive`, `mailbox.ack`; status, approver subject, expiry and revocation metadata.
- Messages: immutable sender/recipient runtime or Nova endpoint, tenant/workspace, message UUID, correlation UUID, bounded schema-versioned JSON payload, created/expiry timestamps, idempotency key and payload digest.
- Deliveries: message UUID, recipient, state, lease owner/token/expiry, attempt count, delivered/acknowledged timestamps, fencing generation.
- Request nonces: runtime/key ID, nonce, request ID, request timestamp and expiry, unique constraints that make replay prevention atomic.

Do not retrofit `app.nova_chat_assignments`: its mandatory human creator, OAuth client and conversation foreign keys encode a different direction and authority model.

Nova responses are distinct messages linked by correlation ID. A delivery acknowledgement is not a response or task completion.

## 4. Database function boundary

The Axiom login receives EXECUTE on a short allowlist of functions only. Suggested API surface:

- `axiom_private.lookup_runtime_key(runtime_id, key_id)`: pre-authentication public-key lookup for the API, returning only the exact registered public key and minimal status metadata. It must not reveal grants, messages, workspace contents or other runtime records.
- Internal nonce-consumption helper: not directly executable by the login. Every state-changing public operation consumes the request nonce and request ID in the same database transaction as that operation.
- `axiom_private.send_message(...)`: validate live runtime status, active exact workspace grant, capability, payload size/schema version, expiry, idempotency and destination; insert message and delivery atomically.
- `axiom_private.claim_messages(runtime_id, workspace_id, limit, lease_duration)`: claim only messages addressed to that exact runtime and workspace using row locking / SKIP LOCKED, with a fresh fencing token.
- `axiom_private.ack_message(runtime_id, message_id, lease_token, outcome)`: acknowledge only the current live lease and exact recipient.
- `axiom_private.get_message_status(runtime_id, message_id)`: reveal only records the runtime is authorized to inspect.

All SECURITY DEFINER functions must:
- Be owned by the non-login mailbox owner.
- Pin `search_path` to trusted schemas (prefer fully qualified names).
- Revoke EXECUTE from PUBLIC and all unrelated roles.
- Validate every argument, state transition, payload bound and target.
- Re-check active registry/key/grant state on every operation.
- Use database time for expiry and lease checks.
- Use fixed SQL, not dynamic SQL built from caller input.
- Be idempotent/fenced where retries are possible.
- Never call general application functions that rely on human `verified_context()`.
- Accept calls only through the dedicated API-held database login; Axiom itself has no database credentials or direct database network path.
- Treat the API as part of the trusted computing base. It must pass only the runtime/workspace/capability resolved from the verified HTTP identity, not model-supplied tenant fields. Re-check current grant/revocation state in the same transaction as the mailbox mutation.
- Never expose key material, unrelated rows, or arbitrary SQL capability.

Prefer no direct RLS table grants to the Axiom login. If FORCE RLS is enabled on mailbox tables, the function owner must have only the necessary policies/privileges; prove function behavior under the actual owner and actual login. SECURITY DEFINER is not a substitute for a privilege audit.

## 5. HTTP identity and canonical request signing

Create a separate Axiom runtime authentication module and route namespace. Reuse reviewed Ed25519/canonicalization ideas from local-worker authentication, but use a distinct domain separator such as `axiom-runtime-request-v1`; do not reuse local-worker identity tables, grants, route permissions or role.

Signed envelope must bind:
- runtime ID and key ID;
- unique request ID and nonce;
- timestamp;
- HTTP method and canonical route path;
- SHA-256 digest of the exact raw request body;
- protocol version and audience.

Reject unknown fields, non-canonical paths, duplicate headers, oversized bodies, stale timestamps, invalid signatures, unknown/retired keys, paused/revoked runtime, revoked/expired workspace grant, and replayed nonce/request ID. Consume replay state atomically before the operation. Tenant/workspace are resolved from the registered grant; model-supplied fields and arbitrary headers cannot select another workspace.

A key rotation creates a new key ID/generation and explicitly retires the old key. Runtime revocation invalidates all active grants and delivery leases. A signed request within its timestamp window must still fail after revocation.

## 6. Database connection and deployment configuration

- Add optional server-only `DATABASE_AXIOM_URL`; absence disables Axiom mailbox endpoints and fails closed.
- No fallback to `DATABASE_URL` or `DATABASE_WORKER_URL`.
- API preflight must establish `current_user = session_user = ed_axiom_login` and reject privileged/inherited roles. Diagnostics report only pass/fail and role name, never URL or password.
- The Axiom host receives only API endpoint, runtime ID, key ID, and its own Ed25519 private key.
- The API deployment alone holds `DATABASE_AXIOM_URL` in its secret store.
- Do not modify generic Preview or Production environment variables. Add an explicitly branch-scoped isolated Preview binding only after the database target and schema lineage are verified and deployment is approved.
- Do not provision a live Neon role or branch as part of an unapproved code change. First prove migrations in ephemeral PostgreSQL 17 CI.

## 7. CI and security proof

Add migration `0032_axiom_runtime_mailbox` and a migration-specific SQL proof. The existing main CI migration step applies migrations 0001-0031 using the PostgreSQL service superuser. Separately, `scripts/test-restricted-tenant-migration.sh` creates a real `ed_migration_ci` login but deliberately excludes migrations 0030 and 0031 from its restricted migration sequence. Do not assume that script currently proves the complete 0001-0031 migration chain under its restricted identity. Before extending it to 0032, decide and test the supported migration authority/ownership model; do not silently claim that its existing run validates all migrations. The Axiom login test is a third, distinct authenticated connection.

Required separate-login test:
1. Apply the supported full migration chain through 0032 in ephemeral PostgreSQL. If 0032 is tested under `ed_migration_ci`, first prove its role-creation and ownership prerequisites in a dedicated migration test; otherwise clearly separate the existing privileged full-chain CI path from the restricted migration-authority proof.
2. Generate a random CI-only Axiom login password in the workflow; mask it and never echo it.
3. Provision the login credential only in the ephemeral PostgreSQL service.
4. Open a new PostgreSQL connection authenticated as `ed_axiom_login`; assert `session_user = current_user = 'ed_axiom_login'`.
5. Prove it cannot read/write ordinary app tables, workspaces, agent tasks, local workers, external-agent grants, OAuth data, signing keys, arbitrary audit rows, or migration metadata.
6. Prove it cannot SET ROLE to `ed_runtime`, `ed_worker_runtime`, any owner/verifier role, or superuser; cannot create schema/table/function; cannot create role/database; cannot bypass RLS.
7. Prove only the approved mailbox functions are executable.
8. Prove valid send/claim/ack works for an active exact grant.
9. Prove cross-tenant/workspace, revoked/expired grant, paused/revoked runtime, retired key, expired lease, stale fencing token, duplicate idempotency key, duplicate nonce/request ID and oversized/invalid payload fail closed.
10. Prove concurrent duplicate nonce consumption and concurrent message claims produce exactly one winner.
11. Prove revocation blocks the next DB function call and invalidates outstanding delivery leases.
12. Prove restart/reconnect preserves pending messages and allows safe lease recovery without duplicate completion.

Existing SQL tests using `SET ROLE` remain useful for catalog/RLS checks, but they do not replace the separate authenticated login connection test.

## 8. API and runtime acceptance

A synthetic test workspace and synthetic messages only:

- Pair runtime with proof of possession; no user key generation without explicit operator action.
- Operator grants one runtime exactly one workspace and messaging-only capabilities.
- Axiom sends a bounded self-assessment request to Nova.
- Nova response is delivered to the same runtime with matching correlation ID.
- Kill/restart Axiom between send, receive and acknowledgement; pending delivery resumes.
- Replay, forged identity, altered body/path/method, cross-workspace access, oversized payload, expired/retired key, revoked grant and stale lease are rejected.
- Message transport cannot call repository, shell, task dispatch, worker, publish, merge, deploy or production operations.
- Verify all inference/execution paths remain $0-only; no metered fallback.
- Record exact commit, migration, CI run, runtime version, message IDs, correlation IDs and test evidence.

## 9. Explicit non-goals

This mailbox does not implement source authoring, local worker dispatch, orchestration task completion, Nova conversation transcript mutation, repository access, tool execution or autonomous production changes. Those remain separate approval-gated workstreams (#49, #50, #51). The mailbox is transport only.

## 10. Rollout gates

1. Review DDL and SECURITY DEFINER ownership/privileges.
2. Pass ephemeral PostgreSQL 17 migration and actual-login tests.
3. Review API authentication and replay/rate/payload controls.
4. Pass process restart, revocation, concurrency and cross-workspace tests.
5. Confirm $0-only routing and no secret leakage.
6. Obtain explicit approval before Neon role/branch provisioning or Preview deployment.
7. Complete a real Axiom-to-Nova round trip before claiming the integration operational.

Until every gate passes, this document is a design contract only.


## 11. Migration and test authority boundaries

There are three distinct identities and tests:
- Migration identity: provisions schema, roles and function ownership under the explicitly supported migration policy.
- Axiom database login: a separate real PostgreSQL login used only by the trusted API, limited to mailbox-function execution.
- HTTP Axiom runtime identity: Ed25519 key-bound runtime authenticated by the API; it never connects to PostgreSQL.

The current CI has two different migration behaviors: the primary schema job applies the full chain using the PostgreSQL service superuser, while the restricted migration script exercises a narrower subset under `ed_migration_ci` and skips 0030/0031. Future work must not blur those proofs. The actual-login test must open a new connection with the Axiom password and assert both `session_user` and `current_user`; `SET ROLE ed_axiom_login` from another account is not equivalent.

## 12. API trust boundary and residual risk

The API service is part of the trusted computing base. PostgreSQL authenticates that service through the dedicated `ed_axiom_login` credential; PostgreSQL does not independently authenticate the Axiom HTTP signature. The API must verify the Ed25519 request, consume its replay identifiers, resolve the exact runtime/key/workspace grant, and pass only server-resolved identity and capability values to the SQL API.

Axiom never receives `DATABASE_AXIOM_URL`, a PostgreSQL password, a database signing key, or direct database network access. Model-generated payload fields and arbitrary HTTP headers cannot select tenant, workspace, runtime, recipient authority, or capabilities.

Mailbox functions re-check live runtime, key and grant state under row locks in the same transaction as each state-changing operation. Request nonce consumption and the associated send/claim/ack operation must be atomic, with unique request/idempotency constraints and exact payload-digest matching on retries. If the API process crashes before commit, neither replay consumption nor the operation commits. If commit succeeds but the HTTP response is lost, an exact retry returns the prior idempotent result and cannot create a second effect.

This design intentionally trusts the API service to bind the verified HTTP principal to SQL arguments. A compromised API process or stolen `DATABASE_AXIOM_URL` can impersonate any runtime within the mailbox function allowlist, subject to live grants. Control this risk through API isolation, secret protection, least-privilege SQL functions, rotation, audit and revocation. Do not add a generic runtime identity branch to the existing human `verified_context()` path.

There is no API-to-database HMAC assertion, second HMAC keyring, or Axiom-specific HMAC verifier in this first slice. Such a protocol would add key lifecycle and canonicalization complexity without removing the API from the trust boundary. If a future architecture requires PostgreSQL to independently verify an assertion from a component outside that trust boundary, design it as a separate versioned protocol with a reviewed verifier and explicit threat model.


## 13. Atomic request replay and mailbox state transitions

The public SQL function surface must not expose a standalone nonce-consumption operation. A caller must never be able to burn a valid request ID/nonce in one committed transaction and then separately perform the intended action, nor may it perform an action after nonce consumption failed.

For each mutating operation (send, claim, acknowledge, cancel if later added), one database transaction must:
1. Lock and re-check the exact runtime and key status.
2. Resolve and lock the exact active workspace grant required for the operation.
3. Validate request timestamp against database time and validate nonce/request ID syntax and uniqueness.
4. Consume both replay identifiers using unique constraints.
5. Perform the requested state transition and persist the exact operation/payload digest.
6. Commit all effects together.

A retry after an uncertain HTTP response is accepted only when it uses the same runtime/key, request ID, nonce, operation, grant, and payload digest. It returns the already committed result without creating a second message or delivery. Reuse of any replay identifier with different operation or payload is rejected. If the transaction rolled back, neither replay identifier nor mailbox mutation remains consumed.

The pre-authentication key lookup is read-only and intentionally separate: it accepts only a runtime UUID and key ID, returns one active public key plus minimal runtime/key status, and does not consume a nonce or disclose workspace grants. The API rate-limits this endpoint and returns indistinguishable failures for unknown runtime/key pairs.

Define delivery state transitions explicitly:
- A new Nova-directed message is `pending`; it is immutable after insertion except for terminal expiry/cancellation metadata.
- A Nova-side consumer claims it atomically as `claimed`, receiving a random high-entropy lease token whose hash alone is stored. Claim increments a monotonic fencing generation and sets a bounded lease expiry.
- A valid acknowledgement from the same authenticated recipient and current unexpired lease transitions it to `acknowledged` or `rejected`. A stale token, expired lease, wrong recipient, revoked runtime/grant, or older fencing generation cannot transition it.
- Axiom-directed replies are separate immutable messages with the original correlation ID and a delivery row scoped to the exact Axiom runtime/workspace. They follow the same pending/claimed/acknowledged lifecycle.
- Lease recovery may return an expired claimed delivery to `pending` only while the recipient runtime and grant remain active and the message has not expired. Every re-claim advances the fencing generation; a previous token can never become valid again.
- Runtime/grant revocation atomically fences active deliveries. Revocation must not silently requeue a message to a different runtime or workspace.

The initial Nova consumer is an application-side trusted service path, not a second external machine principal. It must be authenticated by the server's existing application runtime boundary and may only claim Nova-directed messages. The Axiom database login must not be able to impersonate Nova or choose an arbitrary recipient. Axiom-originated sends target the fixed Nova service endpoint; Axiom replies are not permitted to route to arbitrary runtime IDs in this first slice.

Message payloads use a versioned strict schema and fixed maximum byte size. Store both the canonical payload digest and schema version. Enforce limits in the API and again in SQL. Correlation IDs are opaque identifiers, not authorization credentials. Do not store arbitrary transcript history or mutate the user's chat conversation as a side effect of this transport.


## 14. Concrete migration ownership and credential provisioning

Migration 0032 must follow the repository's established least-privilege role-handoff pattern without granting Axiom any migration authority.

1. Create `ed_axiom_mailbox_owner` and `ed_axiom_runtime` as NOLOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, NOINHERIT roles. Create `ed_axiom_login` as LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS, INHERIT. The migration creates the login without a source-controlled password.
2. Grant `ed_axiom_runtime` to `ed_axiom_login` without ADMIN OPTION. Do not grant the login or runtime role membership in any other role.
3. Grant `ed_axiom_mailbox_owner` to the verified migration identity only as needed for `SET ROLE` during DDL. This is a migration-time membership, not an application membership.
4. Temporarily grant database CREATE to `ed_axiom_mailbox_owner`, switch to that role, create `axiom_private` with that role as owner, and create the tables and SECURITY DEFINER functions under that owner. Reset role and revoke temporary database CREATE before commit.
5. Revoke PUBLIC privileges on the schema, tables, sequences and functions. Grant schema USAGE and EXECUTE on the exact public function signatures only to `ed_axiom_runtime`. Grant no table or sequence privileges to either runtime role.
6. Ensure `ed_axiom_mailbox_owner` has no LOGIN, no application table privileges, no membership in `ed_runtime`, `ed_worker_runtime`, or owner/verifier/key-owner roles, and no residual database CREATE. The mailbox login must not be a member of the mailbox owner.
7. Set the `ed_axiom_login` password only in deployment/CI secret provisioning. CI must use a generated ephemeral password and a separate PostgreSQL connection. Production provisioning remains a separately approved operator action.

Do not rely on role names alone. Migration assertions must inspect `pg_roles`, `pg_auth_members`, schema owners/ACLs, table ACLs, function ACLs and database privileges. Assert the mailbox owner and runtime roles have no elevated flags and that `ed_axiom_login` cannot assume any role other than its intentionally inherited mailbox runtime role.

The dedicated schema should not depend on `app` tables or the human signed-context functions in this first transport slice. This keeps the migration testable on the restricted migration harness's pre-0030/0031 schema as well as the full CI schema. Tenant/workspace IDs are authorization attributes in the Axiom grant registry, not foreign keys that would grant the Axiom function owner indirect access to application tables. The trusted API resolves human approval and workspace existence before provisioning a grant; grant provisioning itself must be an operator-only path added separately.

The CI proof has two independent phases:
- Migration phase: apply 0032 as the intended migration identity in a disposable database and assert all role/schema ownership/ACL invariants, including cleanup of temporary CREATE privileges.
- Runtime phase: set a masked random password for `ed_axiom_login`, connect in a new `psql` process using that credential, and assert `session_user = current_user = 'ed_axiom_login'`. Verify allowed function calls and denied direct access/role escalation from this actual login. A `SET ROLE` performed by the migration connection is not evidence for the runtime phase.


## 15. Workspace and tenant lifecycle revocation

The mailbox schema may keep its own grant registry, but its authorization must not outlive the application workspace or tenant that the grant refers to. API-time validation alone is insufficient because a workspace can be suspended concurrently with a mailbox send or delivery claim.

Migration 0032 must install database lifecycle hooks on `app.workspaces` and `app.tenants`:
- When a workspace leaves `active` status or is deleted, revoke every active Axiom grant for that exact tenant/workspace and fence/cancel every pending or claimed delivery covered by those grants.
- When a tenant leaves `active` status or is deleted, do the same for every Axiom grant under that tenant.
- Perform the grant and delivery invalidation in the same transaction as the workspace/tenant lifecycle change. A failed trigger must abort the lifecycle change rather than leave a still-authorized mailbox grant behind.
- The trigger function is a narrowly scoped SECURITY DEFINER function owned by `ed_axiom_mailbox_owner`, with a fixed search_path and no caller-controlled dynamic SQL. Grant EXECUTE only to the role that owns/executes the application lifecycle update path as required by PostgreSQL trigger invocation. Do not grant direct Axiom-login access to these revocation functions.
- The function only revokes authority; it cannot create grants, reactivate runtimes, or send messages.

Define and test the concurrency boundary. Mailbox send/claim/ack operations lock and re-check the exact grant row before committing. Lifecycle triggers update/lock the same grant rows and invalidate related delivery leases. If the mailbox operation obtains the grant lock first, it may commit before the suspension transaction, after which the trigger must revoke the resulting outstanding delivery before the suspension commits. If the lifecycle transaction obtains the grant lock first, the mailbox operation waits and then observes the revoked grant. No delivery may remain claimable after the workspace/tenant suspension commits.

This lifecycle hook is a deliberate integration point with the existing application schema; it does not grant the Axiom login access to `app.workspaces` or `app.tenants`. The Axiom runtime still has no direct application-table privileges. Include real PostgreSQL concurrent-connection tests for send-versus-suspend, claim-versus-revoke and late acknowledgement after suspension.


## 16. Pairing and operator control plane

Axiom cannot self-register, self-approve, expand its workspace scope, or rotate its own identity into authority. The first pairing flow is an operator-controlled ceremony:

1. An authenticated tenant owner/admin creates a short-lived, single-use pairing challenge. The server records the approving human subject, challenge ID/bytes, expiry and requested non-authoritative runtime label. Creating a challenge grants no mailbox capability.
2. Axiom generates an Ed25519 keypair locally. Its private key remains on the Axiom host. It submits the public key and proof of possession over the exact challenge using a distinct domain separator, `axiom-runtime-pairing-v1`.
3. The server validates challenge expiry, one-time consumption, approving actor, key format and proof of possession. The runtime and public-key record are created in a pending/ungranted state. A pairing challenge is not a workspace grant.
4. The owner/admin explicitly approves one exact tenant/workspace and the initial messaging capabilities. The server verifies the actor's current owner/admin membership and the workspace/tenant are active, then inserts the grant. No grant is inferred from the challenge, runtime label, requested capabilities, or model output.
5. The runtime can authenticate only after its key and at least one exact workspace grant are active. A runtime with no active grant may perform no mailbox operation other than a narrowly bounded status check.
6. Key rotation uses a new key ID and a new proof-of-possession challenge approved by the operator. The old key is retired/revoked according to an explicit overlap window. Runtime revocation invalidates all keys, grants and deliveries.

The server must derive the approving human subject from its verified user session, never from request JSON. The audit record stores both the stable Axiom runtime ID/key ID and the approving human subject as distinct actors. Do not use `pairedBySubject` as Axiom's identity and do not reuse local-worker registry rows.

Initial API route contract (names may follow repository conventions, but semantics are fixed):
- Operator-authenticated: create pairing challenge, approve exact workspace grant, revoke grant, pause/revoke runtime, approve key rotation.
- Runtime-authenticated: submit pairing proof, send one Nova-directed message, poll only messages addressed to its exact runtime/grant, acknowledge/reject a current delivery lease, and read bounded status for its own message IDs.
- Nova application service: claim only Nova-directed messages, then create a separate correlated reply addressed to the exact originating runtime. It cannot use the Axiom runtime credential or choose arbitrary runtime/workspace destinations.

Do not expose an operator endpoint that accepts arbitrary `runtime_id`, tenant, workspace, approver, capability or key status from the model/runtime. Resolve those values from verified human identity, consumed pairing challenge, registered key and explicit approval. All operator actions require audit events and idempotent request IDs.

## 17. Implemented inbox slice and remaining acceptance

The current draft branch now contains the following source implementation, subject to exact-head CI and review:

- Migration 0036 adds claim_next_for_axiom and acknowledge_for_axiom. Both bind the operation to the authenticated runtime ID, active key, exact workspace grant and message.receive capability. Claim creates a bounded lease, stores only the SHA-256 lease-token digest, and increments a monotonic fencing generation. Acknowledgement requires the exact unexpired token and generation, then atomically marks the delivery acked and its message completed.
- Migration 0037 adds renew_for_axiom, which renews only the exact live delivery lease, and permits the /renew route in the replay-nonce constraint. Exact retries of a committed renewal return the current expiry only while the same lease remains live.
- Runtime HTTP routes exist for POST /api/axiom/v1/poll, /ack, and /renew. They use the same Ed25519 request authentication, bounded strict JSON parsing, dedicated DATABASE_AXIOM_URL, and restricted SQL function surface as /send.
- Poll verifies the stored payload digest and strict self-assessment response schema before returning a lease to the runtime. Empty inboxes return an explicit empty result.
- SQL and route tests cover inbox claim, acknowledgement, renewal, malformed bounds, exact acknowledgement/renewal retry, stale token rejection, payload digest verification and the function privilege boundary.
- Migration 0038 installs statement-level lifecycle triggers on app.workspaces and app.tenants. They revoke grants and cancel pending/claimed messages and pending/leased deliveries in the same transaction as workspace quarantine/archive/deletion or tenant suspension/closure/deletion. The trigger functions run as the dedicated mailbox owner and are callable only through the application table-owner role; they do not give Axiom direct app-table access. Grant IDs are locked in deterministic order, followed by message and delivery rows.
- Migration 0039 adjusts the runtime public-key PEM constraint to accept the canonical terminal newline emitted by Node.js SPKI PEM export. This is required because pairing normalizes and stores `createPublicKey(...).export({ type: "spki", format: "pem" })` output verbatim. It still rejects non-whitespace data after the PEM footer; the SQL test covers both cases.
- The CI suite now includes independent-connection PostgreSQL race tests for both orderings of claim versus workspace suspension: a claim that commits first is subsequently fenced by suspension; a suspension that commits first causes the waiting claim to fail closed.

Important poll retry behavior: a poll consumes its request ID and nonce in the same transaction as the claim. Because the database stores only a hash of the lease token, it does not persist the plaintext token for replay. If the poll response is lost after commit, retrying the same signed poll is rejected; after the bounded lease expires, the runtime must issue a fresh poll with new replay identifiers. Reclaim advances the fencing generation, so the lost attempt cannot later acknowledge the delivery. This is an intentional security-over-immediate-retry tradeoff and must be visible in the runtime client behavior.

## 18. Operator pairing, lifecycle and host-side key ceremony

The operator-control-plane draft adds the human-controlled registration and lifecycle surface:

- `POST /api/workspaces/{workspaceId}/axiom-runtimes` creates an idempotent pending runtime and one Ed25519 pairing challenge. The response includes the runtime ID inside the challenge object so it can be exported as a self-contained challenge file.
- `POST /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/pair` verifies proof of possession against the registered public key and consumes the exact challenge in the same signed workspace transaction.
- `POST /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/grants` separately approves only the mailbox capabilities `message.send` and/or `message.receive` for a bounded expiry. `DELETE .../grants/{grantId}` revokes that exact grant.
- `POST .../{runtimeId}/pause` fences pending and leased mailbox work and revokes active grants. `POST .../{runtimeId}/resume` reactivates a paused runtime but does not restore grants. `POST .../{runtimeId}/revoke` permanently revokes the runtime, all keys and all grants after explicit confirmation.
- `GET .../{runtimeId}/keys`, `POST .../{runtimeId}/keys/rotate`, and `POST .../{runtimeId}/keys/{keyId}/retire` expose public key metadata, including `retiredAt`, and an overlap-based Ed25519 rotation ceremony. The old key remains active until the new key has proved possession and the operator explicitly retires the old key. The final active key cannot be retired, and a retired/revoked fingerprint can never be registered again for that runtime.
- These routes require a verified Neon human identity, reject external OAuth clients, require same-origin for cookie-authenticated mutations, check active workspace owner/admin membership and use the signed human workspace transaction. Database functions independently validate the signed scope and operator role. Axiom's restricted runtime database login cannot execute these operator functions or read the operator tables directly.
- Migrations 0040-0044 add the narrow operator SQL functions, idempotent registration and grant approval, lifecycle and rotation state, output-column-safe function replacements, and runtime status/key ordering. SQL tests exercise registration, grant replacement, key overlap/retirement, pause/resume/revoke and message cancellation. Operator cancellation and tenant/workspace suspension advance delivery fencing generations and clear lease claim metadata.

The Linux/WSL2 host-side utility is `scripts/axiom-runtime-operator.mjs`:

```sh
node scripts/axiom-runtime-operator.mjs keygen --path /absolute/path/axiom-runtime.key
node scripts/axiom-runtime-operator.mjs sign-pairing --key /absolute/path/axiom-runtime.key --challenge-file /absolute/path/pairing-challenge.json
```

The key-generation command reuses the already-audited owner-only Ed25519 file-storage primitive: Linux/WSL2 only, owner-only directory/file permissions, no symlink following, atomic no-overwrite creation and no private-key output. Axiom has a distinct runtime ID, database identity, key-registration record and domain-separated pairing signature; this does not pair it as a local worker or grant worker permissions. The signing command accepts the exported pairing challenge object, rejects expired/consumed challenges and rejects a fingerprint mismatch before producing a signature. It does not make a network request. The operator must submit the public key to the authenticated registration route, export the returned challenge object, sign it locally, and submit the proof to the authenticated pair route. The host must then receive a separate explicit workspace grant.

This remains a source implementation, not a live installation. No user-machine key has been generated, no Axiom process has been registered or paired, no grant has been issued, and no real Axiom-to-Nova-to-Axiom exchange has occurred. No shared Preview or production database has been migrated.

Do not describe the mailbox as operational until exact-head CI passes and a real synthetic-workspace send -> Nova claim/complete -> Axiom poll/renew/ack test survives process restart and proves replay, revocation, cross-workspace denial and lease fencing. The Axiom process must also produce its own evidence-backed self-assessment through this channel before the self-development goal is considered achieved.
