# Axiom Runtime Mailbox: Implementation Contract

Status: design contract, not implemented behavior.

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

The migration role may provision the role pair using the repository's existing role-creation pattern. Runtime secrets are provisioned out of band. The login password is never stored in source control, migration SQL, logs, diagnostics, pairing payloads, or Axiom's host environment.

The dedicated login must not have USAGE/CREATE on privileged schemas or direct SELECT/INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER on application, key, workspace, task, worker, OAuth, or audit tables. It must not be able to SET ROLE into any other role.

## 3. Data model

Use a dedicated schema such as `axiom_private`, inaccessible to PUBLIC and ordinary application roles. Keep all rows tenant/workspace-bound and use restrictive constraints, foreign keys, and indexes.

Required conceptual records:

- Runtime registry: stable runtime UUID, status, created/approved/revoked timestamps, non-secret display label, version/capability metadata, last-seen timestamp.
- Runtime keys: runtime UUID, key ID/generation, Ed25519 public key, status, created/retired/revoked timestamps. Private keys never enter the database.
- Workspace grants: runtime UUID, tenant UUID, workspace UUID, capability limited initially to `mailbox.send`, `mailbox.receive`, `mailbox.ack`; status, approver subject, expiry and revocation metadata.
- Messages: immutable sender/recipient runtime or Nova endpoint, tenant/workspace, message UUID, correlation UUID, bounded schema-versioned JSON payload, created/expiry timestamps, idempotency key and payload digest.
- Deliveries: message UUID, recipient, state, lease owner/token/expiry, attempt count, delivered/acknowledged timestamps, fencing generation.
- Request nonces: runtime/key ID, nonce, request ID, request timestamp and expiry, unique constraints that make replay prevention atomic.

Do not retrofit `app.nova_chat_assignments`: its mandatory human creator, OAuth client and conversation foreign keys encode a different direction and authority model.

Nova responses are distinct messages linked by correlation ID. A delivery acknowledgement is not a response or task completion.

## 4. Database function boundary

The Axiom login receives EXECUTE on a short allowlist of functions only. Suggested API surface:

- `axiom_private.lookup_runtime_key(runtime_id, key_id)`: public-key lookup for API authentication, returning only active public key metadata.
- `axiom_private.consume_request_nonce(runtime_id, key_id, nonce, request_id, request_time)`: atomically reject duplicate, expired or out-of-window requests.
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


## 11. API-to-database identity assertion

The dedicated PostgreSQL login authenticates the API service, not the Axiom process. Consequently, SQL functions must not treat an arbitrary `runtime_id` function argument as cryptographic proof of the HTTP caller.

After verifying Axiom's Ed25519 request, the API creates a short-lived assertion using a separate server-only API-to-database signing key. The assertion is bound to:
- Axiom runtime ID and registered key ID;
- the exact active tenant/workspace grant and capability;
- operation name and API audience;
- request ID and consumed nonce;
- SHA-256 digest of the exact operation payload;
- issue/expiry times and a unique assertion ID.

The database function verifies this assertion using a dedicated verifier/key-owner boundary, then rechecks live runtime, key, grant, expiry and revocation state in the same transaction as the mutation. A caller cannot change the operation, workspace, recipient, message body or payload digest after signing. Assertion replay is rejected or made idempotent by a unique assertion/request key.

The assertion signer is held only by the trusted API service. It is not the Axiom Ed25519 private key, not the existing human database-context signing key, and not available to Axiom or model context. The Axiom database login cannot read the verifier key table. Do not add a generic runtime identity branch to the existing human `verified_context()` path.

## 12. Migration and test authority boundaries

There are three distinct identities and tests:
- Migration identity: provisions schema, roles and function ownership under the explicitly supported migration policy.
- Axiom database login: a separate real PostgreSQL login used by the API, limited to mailbox function execution.
- HTTP Axiom runtime identity: Ed25519 key-bound runtime authenticated by the API; it never connects to PostgreSQL.

The current CI has two different migration behaviors: the primary schema job applies the full chain using the PostgreSQL service superuser, while the restricted migration script exercises a narrower subset under `ed_migration_ci` and skips 0030/0031. Future work must not blur those proofs. The actual-login test must open a new connection with the Axiom password and assert both `session_user` and `current_user`; `SET ROLE ed_axiom_login` from another account is not equivalent.


## 13. Concrete API-to-database assertion profile

Migration 0014 already installs `pgcrypto` in `app_private` and exposes `app_private.hmac(bytea, bytea, text)` only to `ed_context_verifier`. Migration 0032 should reuse this established PostgreSQL primitive, but create a separate Axiom key and verifier boundary. Do not reuse the human context key table, verifier function, GUC namespace, or role memberships.

Recommended Axiom-specific separation:
- `axiom_keys` owned by `ed_axiom_key_owner`, containing versioned HMAC keys and status metadata.
- `axiom_private` owned by the narrow verifier/function boundary, containing fixed SECURITY DEFINER functions and private replay state.
- `ed_axiom_assertion_verifier` is NOLOGIN and receives SELECT only on the Axiom key table plus EXECUTE on `app_private.hmac(bytea, bytea, text)`.
- `ed_axiom_mailbox_owner` is NOLOGIN and owns only mailbox tables/functions. It must not inherit the assertion verifier or key-owner role. Where function composition is needed, make the verifier a narrowly callable function with a fixed result contract; do not grant broad role membership.
- `ed_axiom_runtime` and `ed_axiom_login` receive only EXECUTE on the public mailbox API functions. Neither can read keys, replay records, runtime registry internals, or arbitrary mailbox tables.

Assertion wire format and canonical MAC input:
1. Use a versioned, strict JSON schema at the API boundary; reject unknown fields and duplicate JSON keys before canonicalization.
2. Build MAC input as UTF-8 fields joined by LF in this exact order, with UUIDs lowercase canonical, timestamps decimal base-10 integers, SHA-256 digests lowercase hex, and no optional/empty fields:
   `axiom-db-assertion-v1`, audience, assertion UUID, runtime UUID, runtime key ID, grant UUID, tenant UUID, workspace UUID, capability, operation, request UUID, nonce SHA-256, payload SHA-256, issued-at milliseconds, expires-at milliseconds.
3. The API computes HMAC-SHA-256 over those exact bytes using the active API-to-DB key. It sends key ID, the exact fields, and a 32-byte MAC encoded as unpadded base64url. The MAC key is separate from Axiom Ed25519 keys and the human context signing keys.
4. PostgreSQL reconstructs the same canonical bytes from validated scalar arguments and calls the Axiom verifier. Compare MAC bytes using a constant-time comparison implementation; do not use ordinary SQL bytea equality as the security comparison.
5. Enforce a short maximum assertion lifetime (60 seconds initially), require issued-at not materially in the future, and use database time for expiry. The verifier resolves key ID to an active key under a row lock and checks key validity.
6. In the same transaction as each mailbox mutation, re-check runtime, runtime key, exact tenant/workspace grant, capability, status, and revocation/expiry. Consume assertion UUID, request UUID and nonce digest under unique constraints in that transaction. A duplicate may return the prior result only when operation and payload digest match exactly; otherwise reject.
7. Use a separate key-provisioning/rotation procedure. The API secret is server-only; it never appears in Axiom configuration, SQL results, pairing responses, model context, logs, diagnostics, or CI artifacts. CI uses a random ephemeral key and masks it.

The verifier must not trust a caller-supplied timestamp or assertion expiry without comparing it against database time. The API signature is evidence of a previously authenticated HTTP request, not permission to bypass current runtime/grant state. Revocation must block the next operation even if the assertion MAC and timestamp remain valid.

Before migration implementation, add a PostgreSQL proof for canonical-byte agreement between the TypeScript signer and SQL verifier, tampered-field rejection, key rotation, expiry, live revocation, and concurrent assertion replay. If constant-time comparison cannot be provided and reviewed in the chosen SQL/extension environment, use a reviewed verifier implementation rather than silently weakening the requirement.


## 14. MAC comparison: implementation claim and threat-model gate

Do not claim that PostgreSQL bytea equality, PL/pgSQL, or a fixed-length loop is formally constant-time unless the exact implementation has been reviewed and measured under the deployed PostgreSQL/runtime/compiler combination.

A fixed 32-iteration XOR/OR accumulator can avoid an obvious early-exit-on-first-difference implementation, but that alone is not a cryptographic constant-time proof. PostgreSQL execution, byte access, memory allocation, branch behavior, query planning, and system scheduling can introduce timing variation. The verifier must not label such a comparator "constant-time" without evidence.

Migration 0032 has two acceptable paths:
1. Use a reviewed constant-time comparison primitive available in the supported PostgreSQL build, with documented provenance and tests; or
2. Explicitly document that SQL-side comparison is fixed-work but not formally constant-time, constrain the threat model and network observability, keep the Axiom DB login isolated behind the trusted API, rate-limit failures, avoid returning detailed verification errors, and obtain explicit security acceptance of the residual timing risk before enabling the mailbox.

The second path is not equivalent to the first. If the threat model requires resistance to a database-side timing oracle and no reviewed primitive is available, fail closed and do not activate Axiom mailbox operations. Do not quietly downgrade the requirement.

Test that invalid MACs of different mismatch positions all execute the same fixed iteration count, but treat that as a regression check, not proof of constant-time behavior. Keep assertion secrets inaccessible to the Axiom login and never expose raw verifier timings or differentiated failure causes to the runtime.
