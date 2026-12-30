# Axiom operator pairing and workspace-grant control plane

Status: design contract for Issue #54. This document is not an implementation claim.

## Purpose

Provide a human-controlled lifecycle for Axiom runtime identities and exact workspace grants. The Axiom host must never receive a human application database credential, operator credential, signing-context key, or authority to approve its own access.

The control plane is separate from the Axiom machine mailbox API:
- Human operator routes use a verified Neon Managed Auth session and the normal server-side application database connection.
- Axiom runtime routes use Ed25519 request authentication and the dedicated `DATABASE_AXIOM_URL` login.
- Nova mailbox service uses its separate `DATABASE_NOVA_MAILBOX_URL` login.
- The three identities and their database permissions must never be merged.

## Existing authorization boundary

The application already has:
- Neon Managed Auth verification in `authenticateNeonUser`, returning a verified subject and optional OAuth client identity.
- `withAuthenticatedWorkspaceTransaction`, which resolves active membership and installs a signed tenant/workspace database context in the same transaction.
- A PostgreSQL verifier function `app_private.verified_context()`, owned by `ed_context_verifier`, that verifies server-signed context bytes.
- `ed_context_verifier` FORCE-RLS policies and narrowly scoped SELECT/row-lock privileges on `app.tenant_memberships`, `app.tenants`, and `app.workspaces`.
- Axiom tables owned by `ed_axiom_mailbox_owner`, with FORCE RLS and no direct table access for the Axiom login.

A route-only owner/admin check is not sufficient. The database mutation must independently derive the approver from the verified signed context and confirm the current membership role.

## Narrow operator authorization bridge

Add one narrowly scoped helper in `app_private`, owned by `ed_context_verifier`, with no caller-supplied subject, role, tenant or workspace arguments. It must:
1. Call `app_private.verified_context()`.
2. Require context kind `tenant` and exact non-null tenant and workspace claims.
3. Lock and recheck the matching tenant, workspace and membership rows.
4. Require tenant and workspace active, membership active, and role exactly `owner` or `admin`.
5. Return only the verified subject, otherwise return NULL/deny.
6. Use a fixed safe search path and be revoked from PUBLIC, `ed_runtime`, Axiom runtime/login and Nova runtime/login.

Grant `ed_axiom_mailbox_owner` USAGE on `app_private` and EXECUTE on this single helper only. Do not grant it direct SELECT/INSERT/UPDATE/DELETE on application tables.

Axiom operator SQL functions are SECURITY DEFINER functions owned by `ed_axiom_mailbox_owner`. They call the helper before every mutation and derive the approver from its return value. Grant `ed_runtime` USAGE on `axiom_private` and EXECUTE only on named operator functions. Do not grant `ed_runtime` direct privileges on any Axiom table. The Axiom machine login receives none of these operator-function privileges.

If this function boundary cannot be proven with the current role graph, stop and design a distinct restricted operator DB principal. Never solve the problem by granting broad app or mailbox table access.

## Human operator routes

All mutating routes:
- Require Neon Managed Auth session tokens. Reject OAuth resource clients.
- For cookie-authenticated requests, require exact same-origin/CSRF protection. Native bearer requests must pass the existing native-auth contract.
- Resolve tenant/workspace only through `withAuthenticatedWorkspaceTransaction`; headers are selection hints, never authorization.
- Require owner/admin in application code for early rejection; the database helper repeats the check under locks.
- Use strict bounded JSON schemas, no unknown fields, stable idempotency keys, no secrets in logs, and private/no-store responses.
- Record immutable audit events with verified subject, tenant, workspace, runtime, action, key/grant IDs, and timestamp.

### Register and pair

1. Register a pending runtime with a server-generated UUID and bounded display label/version/environment/instance metadata.
2. Create a 5-minute, single-use pairing challenge bound to runtime ID, key ID, tenant ID, workspace ID, verified approver subject, 32 random challenge bytes, and expiry. Use a domain-separated pairing signature.
3. Return the challenge only to the authenticated operator. The runtime host signs locally with its Ed25519 private key. Private key bytes never leave the host.
4. Pairing completion retrieves the authoritative challenge from the database, verifies canonical Ed25519 SPKI and proof-of-possession, then atomically locks and consumes the challenge, inserts the public key/fingerprint, and activates the runtime. Recheck actor/workspace/runtime/key/expiry under the transaction. Concurrent/replayed completion must have exactly one winner.
5. Workspace grant approval is a separate explicit operator action. It binds one runtime to one tenant/workspace, an exact subset of `message.send` and `message.receive`, an approver, and a bounded expiry (maximum 365 days). Pairing does not imply a grant.

### Lifecycle

Provide explicit:
- Key rotation with an operator-approved overlap window, new key ID and proof-of-possession; retirement of the old key is a separate action.
- Key retirement/revocation, grant revocation, runtime pause, runtime revocation.
- Read-only owner/admin status for runtime metadata/last-seen, public-key fingerprints/status, exact workspace grants/capabilities/expiry, and pending/leased delivery counts.

Revocation must fence new requests immediately. It must invalidate outstanding delivery leases and reject late ack/renewal. Pause semantics must be explicit and consistent; no ambiguous “pause but maybe existing work continues” behavior.

## Locking and transaction requirements

Document one lock order for operator functions and mailbox/lifecycle functions. At minimum, never lock a pairing challenge/grant/message and then reach backward to lock runtime or workspace. Prefer:
1. Tenant/workspace/membership authorization rows in deterministic order.
2. Runtime registry row.
3. Runtime key row.
4. Pairing challenge or workspace grant row.
5. Message row.
6. Delivery row.
7. Request nonce row.

Candidate discovery can be unlocked, but every candidate must be rechecked after ordered locks. Avoid adding operator functions that invert the existing mailbox order (runtime → key → grant → message → delivery). If the two paths cannot share one safe order, split operations so they do not acquire the conflicting lock sets and add barrier-controlled PostgreSQL tests.

## Required verification

- Actual independent PostgreSQL connections as `ed_runtime_login`, `ed_axiom_login`, and `ed_nova_mailbox_login`; `SET ROLE` in a shared session is not sufficient.
- `ed_runtime_login` can execute only named operator functions and cannot directly read/write `axiom_private` tables.
- `ed_axiom_login` cannot execute operator functions or access `app` tables, membership data, signing keys, or Nova service functions.
- `ed_axiom_mailbox_owner` cannot directly read application tables; it can call only the one signed-context operator verifier helper.
- Unauthenticated, OAuth client, member/viewer, wrong workspace/tenant, stale membership, suspended workspace/tenant, forged/expired context, and CSRF requests denied.
- Pairing challenge signature tampering, wrong key/runtime/actor/scope, expiry and concurrent replay denied.
- Grant scope/capability/expiry/revocation enforced by the database, not just route code.
- Key rotation, retired/revoked key, pause/revoke, lease fencing and late ack/renewal tests.
- Restart-safe audit and status data; no private key or database credential in API responses, logs, messages or model context.
- All PostgreSQL tests use disposable CI databases. No live shared Preview/production migration, paid service, deployment, merge, or real host pairing as part of CI.

## First end-to-end acceptance slice

In a disposable test workspace:
1. An owner registers a pending Axiom runtime and creates a challenge.
2. A local test process generates an Ed25519 key in a temporary protected directory, signs the exact challenge, and submits the public key/proof.
3. The owner separately approves a workspace grant with only the needed mailbox capabilities and a short expiry.
4. The runtime signs a message request; Nova claims and replies; Axiom polls and acknowledges.
5. Restart both service processes between delivery and reply, and prove durable recovery.
6. Revoke the grant and prove the next request is denied and an in-flight lease cannot be renewed or acknowledged.
7. Replay the pairing proof, signed request and ack; all are rejected or return the same idempotent result without duplicate effects.

Until this passes, describe the channel as implemented transport primitives, not a live Axiom connection or operational self-assessment loop.

## Implemented first slice (migration 0040)

Migration `0040_axiom_operator_authorization.sql` adds the first database authorization primitive:
- `app_private.require_axiom_workspace_operator()` is a pinned SECURITY DEFINER function owned by `ed_context_verifier`.
- It accepts no caller-supplied identity or scope. It reads the signed context through `app_private.verified_context()`, then locks/rechecks the exact active tenant, workspace and membership.
- It returns the signed subject only when the live membership role is `owner` or `admin`; all invalid, expired, stale, wrong-scope and unsupported contexts return NULL.
- `ed_axiom_mailbox_owner` receives only app_private schema USAGE and EXECUTE on this one helper. It receives no direct app schema or table privileges.
- The helper is not executable by `ed_runtime`, Axiom runtime/login, or Nova runtime/login.

The SQL proof covers owner/admin acceptance and member/viewer, revoked membership, wrong tenant/workspace, expired/forged context, and archived workspace denial. It also checks the function owner/search_path and privilege separation. The proof currently uses disposable CI role switching for this helper; the operator mutation API and independent `ed_runtime_login` proof remain outstanding. Do not describe the operator control plane as operational until those are implemented and tested.

## Implemented registration slice (migration 0041)

Migration `0041_axiom_runtime_registration.sql` adds a SECURITY DEFINER operation owned by `ed_axiom_mailbox_owner` and callable by `ed_runtime` only:
- `axiom_private.register_runtime_with_pairing_challenge(...)` requires the signed-context helper, which returns the verified actor and exact tenant/workspace scope.
- The function creates a pending runtime and a five-minute, single-use challenge bound to the verified actor, tenant, workspace, key ID and 32-byte challenge.
- A scoped idempotency key serializes concurrent registration attempts. Replays return the original runtime/challenge; reusing the key with changed immutable registration fields returns a conflict.
- Operator audit records capture runtime registration and challenge creation. The audit table is FORCE-RLS protected and append-only.
- `ed_runtime` receives only schema USAGE and EXECUTE on the registration function. It has no direct Axiom table access. Axiom and Nova machine logins cannot execute the operator function.

A human route now exists at `POST /api/workspaces/{workspaceId}/axiom-runtimes`. It requires Neon Managed Auth, rejects OAuth clients, requires same-origin for cookie-authenticated requests, validates a bounded strict body, resolves the signed workspace context, and checks owner/admin before calling the SQL function. It returns the public challenge only; no private key or database credential is involved. Idempotent retries return the persisted runtime and challenge status rather than assuming they remain pending.

SQL and route tests cover owner/admin authorization, member denial, cross-scope/forged/expired context, role privilege separation, idempotency replay/conflict, audit immutability, OAuth denial, CSRF/origin checks, schema validation and persisted lifecycle status.

Pairing proof submission/consumption, explicit grant approval/revocation, key rotation, runtime pause/revoke, read-only status, and actual independent-login proof for the `ed_runtime_login` operator surface remain outstanding. The operator control plane is not yet complete or operational.
