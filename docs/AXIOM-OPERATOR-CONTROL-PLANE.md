# Axiom operator pairing and workspace-grant control plane

Status: partially implemented on PR #55. The routes, SQL functions, UI, CLI helpers, and disposable-PostgreSQL tests are implementation work, not acceptance evidence. Exact-head CI and first-run Axiom↔Nova runtime acceptance remain mandatory.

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

## Operator context bridge (provisioned with the PR #53 base)

The PR #53 base adds `db/provision/axiom-mailbox-context-grants.sql`, a privileged provisioning step run after migration 0014:
- It installs `app_private.verified_axiom_operator_subject(tenant, workspace)`, a pinned SECURITY DEFINER function owned by `ed_context_verifier`.
- The helper checks the server-signed tenant/workspace context against both supplied scope IDs, then locks tenant → workspace → membership in that order and returns the verified subject only for an active owner/admin membership.
- `ed_axiom_mailbox_owner` receives only `app_private` schema USAGE and EXECUTE on this exact helper. It receives no direct app schema/table access.
- The helper is not executable by `ed_runtime`, Axiom runtime/login or Nova runtime/login.
- Both normal CI and the restricted non-superuser migration harness run the privileged provisioner after migration 0014. It is not an application migration and must be provisioned before migration 0041.

The registration function passes its requested tenant/workspace IDs to this helper. Those values are not trusted merely because they are parameters: the helper requires exact equality with the server-signed database context and rejects wrong-scope requests.

## Implemented operator API slice (migrations 0040–0044)

Migration `0040_axiom_operator_control_plane.sql` from the PR #53 base adds SECURITY DEFINER functions for:
- Creating a pending runtime, public key and workspace-bound pairing challenge.
- Retrieving the exact pending challenge under row locks.
- Completing proof-of-possession pairing and activating the runtime/key.
- Creating and revoking exact workspace grants.
- Listing runtimes with their latest key and workspace-grant status.

Migration `0041_axiom_runtime_registration.sql` adds:
- `axiom_private.operator_create_pairing_challenge_idempotent(...)`, a narrow server-side wrapper around the base challenge-creation function.
- A scoped idempotency table and advisory lock. Concurrent challenge creation for the same operator/workspace is serialized; replay returns the original challenge, and changed immutable request fields conflict.
- An append-only trigger for operator audit events.
- Revocation of direct `ed_runtime` execution on the lower-level non-idempotent challenge-creation function. The application role can call only the idempotent wrapper.

Human routes now include:
- `POST /api/workspaces/{workspaceId}/axiom-runtimes`: accepts a public Ed25519 SPKI key and bounded runtime metadata, validates/canonicalizes the key, computes its fingerprint, creates the pending runtime/key/challenge, and returns the public challenge.
- `POST /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/pair`: retrieves the authoritative challenge under locks, verifies Ed25519 proof-of-possession against the stored public key and exact challenge scope, then consumes the challenge and activates the runtime in the same workspace transaction.
- `POST /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/grants`: separately approves only `message.send` and/or `message.receive` for a bounded expiry. Repeating the exact active grant request returns the existing grant without a second audit event; changing capabilities or expiry requires revocation first.
- `DELETE /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/grants/{grantId}`: revokes the exact grant and delegates lease/message fencing to the database function.

All these routes require Neon Managed Auth, reject OAuth clients, require same-origin for cookie-authenticated mutations, use the signed workspace transaction, and check owner/admin before calling the database. The database functions independently verify the signed scope and live owner/admin membership. No private key or database credential is returned.

The SQL proofs cover role/function privilege separation, direct-table denial, owner/admin registration, member and wrong-scope/forged/expired-context denial, idempotency replay/conflict, audit immutability, pending challenge visibility, grant replay/conflict/revocation/replacement, and an independent `ed_runtime_login` connection invoking only the narrow operator API. Route-level tests cover registration, Ed25519 pairing proof, grant approval and grant revocation. Migration 0042 serializes grant creation/replay/revocation on the runtime row and returns an existing grant only when capabilities, expiry and approving subject match exactly.

## Additional lifecycle implementation (migrations 0042–0044)

Migration 0042 adds explicit key and runtime lifecycle operations:
- Key rotation creates a new operator-approved pairing challenge and requires proof-of-possession before the new key becomes active. The old key remains active during the overlap window until separately retired.
- Key retirement is a distinct operator action and is recorded in the immutable audit trail.
- Runtime pause revokes active workspace grants, revokes pending pairing challenges, cancels pending/claimed messages, cancels and fences pending/leased deliveries, clears lease material, and advances delivery fencing generations.
- Runtime resume restores the runtime status only. It does not restore revoked workspace grants; an owner/admin must approve new grants.
- Permanent runtime revocation revokes every key and active grant, cancels/fences outstanding messages and deliveries, and cannot be reversed.
- Pause/revoke are scoped to the original pairing operator and reject global lifecycle actions while another workspace has an active grant or pending challenge. The other workspace's operator must revoke its own authority first.

Migration 0043 makes workspace-grant creation idempotent under runtime-row serialization. Migration 0044 qualifies output-column-colliding DML references in the operator functions and includes the unpaired-runtime revocation guard needed to clean up a registration whose first challenge was never completed.

The UI now includes an owner/admin Axiom Runtime Manager for registration, pairing, grant management, key rotation/retirement, pause/resume/revoke, and read-only runtime/key/grant status. The Linux/WSL2 operator CLI adds protected key generation and challenge signing by reusing the audited local-worker Ed25519 key-file primitive. It does not reuse worker identity or worker permissions.

The lifecycle SQL suite exercises key overlap and retirement, message and delivery fencing on pause, no grant restoration on resume, reapproval, permanent revocation, and cleanup of an unpaired registration. Route tests cover the operator endpoints. These are test definitions; they become evidence only when the exact current head's CI completes successfully.

Still not accepted:
- Exact-head CI and browser E2E after the latest base synchronization and lifecycle fixes.
- Actual owner-approved pairing on a real Linux/WSL2 host, using a locally generated protected key.
- A live Axiom runtime identity and a restart-tested Axiom → Nova → Axiom message round trip.
- Replay, expiry, cross-workspace, grant revocation, and late-ack/renewal rejection verified across the running services, not only isolated SQL and route tests.
- Integration of the mailbox into Axiom's actual agent tool surface, so Axiom can request a self-assessment and respond with durable evidence.

The control plane remains draft and unaccepted. No live Preview/production migration, deployment, merge, real runtime pairing, or paid service use is authorized by this work.
