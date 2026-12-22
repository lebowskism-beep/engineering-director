# ADR 0001: Identity and Transactional Storage

- **Status:** Neon Postgres and Managed Better Auth connected; initial schema and AuthFn implementation committed, but schema unapplied and live authentication not yet verified
- **Date:** 2026-12-22
- **Scope:** Customer identity, tenant isolation, operation ledger, workspace coordination, approvals, quotas, and audit

## Context

Engineering Director currently runs as a Vercel Eve agent. Its authored channel accepts verified Vercel OIDC service callers and local development, while rejecting unauthenticated production requests. That is an infrastructure boundary, not a customer sign-in system.

Eve already provides an important session-level protection: its built-in session routes admit only authenticated members of the target session. A caller who is not a member receives the same response as a nonexistent/inactive session. This should be used rather than reimplemented. The application must still establish a distinct verified customer identity, verify tenant membership, and prevent a member from carrying a session into a different tenant context.

A Vercel project has now been created and linked to this repository:
- Team: `KungFuDrew` (`team_21OK5cl0mOiBNRKjq3LQa0vO`)
- Project: `engineering-director` (`prj_RrlhYIEplfOEOs3QzwCbsGyM1plI`)
- Git repository: `lebowskism-beep/engineering-director`
- Production branch: `main`
- The initial Git-linked deployment built the existing `main` baseline and became READY with a production target. This was an unintended consequence of the project-creation action's default deployment behavior. Do not treat it as approval to deploy future feature branches or promote releases. No feature-branch code has been merged or released.
- Neon Marketplace is connected to the Vercel project. The Vercel project has database connection variables (`DATABASE_URL`, `POSTGRES_URL`, and non-pooled variants) plus Managed Better Auth URLs/JWKS variables for Preview and Production. The installed integration reports the Free plan. Secret values were not read. The Neon resource configuration listing did not expose project metadata, so region, branch identity, retention, and backup configuration still require confirmation. Neon's Vercel integration documentation states that Production uses the branch selected during connection (or the project default), while Preview deployments receive a separate `preview/<git-branch>` child branch. Preview and Production variables therefore must not be treated as proof of one shared database target. The exact selected Production branch and Preview branch behavior for this project still require confirmation in the Neon Console. Reference: https://neon.com/docs/guides/neon-managed-vercel-integration.

## Selected implementation direction

### Database: Neon Postgres through Vercel Marketplace

Use the connected Neon Postgres project as the intended transactional source of truth. The Vercel Marketplace Free plan is connected; the database is not yet used by application code. Confirm the actual region, branch mapping, retention, backups, connection limits, and operational behavior before production use.

Reasons:
- Native Vercel Marketplace path and automatic project environment-variable wiring.
- PostgreSQL transactions, constraints, row locks, and conditional updates are suitable for operation claims, workspace writer coordination, fencing tokens, and atomic quota reservations.
- The database stores application-owned tenants and memberships, workspace ownership, operation ledger entries, approval evidence, quotas, and audit events. Neon Managed Better Auth retains its own provider-managed identity/session records in `neon_auth`.
- A single transactional authority is simpler to reason about than splitting correctness across Eve state, Redis, and a second database.

Do not use Redis or a KV store as the authoritative workspace lock. A cache may be added later for non-authoritative acceleration, but Postgres remains the correctness boundary.

### Database access

Use a PostgreSQL driver that supports interactive transactions and row-level locks. Neon documents its Pool/Client WebSocket transport as the path for interactive transactions and node-postgres compatibility; its HTTP neon() function is for single queries or non-interactive batches and is not sufficient for a transaction that must lock a row, inspect state, and conditionally update it across multiple statements.

The initial implementation should keep the database layer small and explicit:
- Parameterized SQL and reviewed schema migrations.
- Transaction helpers with bounded timeouts.
- Unique constraints and foreign keys for ownership.
- SELECT FOR UPDATE or atomic conditional updates for operation/workspace claims.
- No ORM abstraction unless it materially improves schema safety without obscuring transaction boundaries.

Confirm the selected Neon connection mode against the actual Eve/Vercel runtime before relying on it in production. Create, use, and close interactive connections within the supported request/workflow step lifetime; do not assume a WebSocket connection survives a durable workflow suspension.

### Identity: Neon Managed Better Auth

Neon Managed Better Auth is enabled through the Neon Marketplace integration. It is built on the Better Auth library, but Neon operates the auth service and stores its users, sessions, and auth configuration in the database's `neon_auth` schema. This is the selected identity provider; do not stand up a second self-hosted Better Auth server or duplicate its user/session tables.

The Vercel integration has supplied `NEON_AUTH_BASE_URL`, `NEON_AUTH_JWKS_URL`, and `VITE_NEON_AUTH_URL`. The browser client should use the supported Neon auth SDK against the branch-specific Auth URL. The Eve service independently verifies the user's signed JWT against the configured JWKS endpoint, requires a valid `sub` and `exp`, and then checks active application membership before constructing an application principal. The selected tenant arrives in a request header but is treated only as a requested scope and must be confirmed against the database. The principal ID is namespaced by tenant and user so switching organizations cannot reuse another tenant's Eve session. Do not trust client-supplied user identity. Keep the JWKS URL server-only. Neon documents signature verification through JWKS and the `sub` claim; do not invent issuer/audience constraints that are not part of the documented Managed Better Auth token contract.

Neon Managed Better Auth's organization plugin has partial support. Do not assume it provides the product's complete tenant/membership policy. Engineering Director should maintain its own tenant and membership authorization records in the application schema, and resolve an active membership for every protected operation. The current Eve integration accepts a Bearer token and a selected-tenant header. The frontend SDK/token retrieval and browser transport still require an integration test. JWT signature, expiration, subject validation, JWKS rotation, and current membership are enforced by the new AuthFn, but the live Neon token and key-rotation contract has not yet been tested against the connected project.

Managed JWT verification is not by itself an immediate revocation mechanism. For operations requiring prompt access removal, the AuthFn must resolve current membership/status from the application database on each request (or use another explicitly bounded revocation strategy). Preserve Eve's built-in session-member checks as an additional boundary.

No separate Better Auth catch-all handler is required for the managed service. The web frontend may expose sign-in UI using Neon's supported SDK, while Eve's existing channel remains a separate service transport. Do not place authored routes inside Eve's reserved `/eve/v1/*` namespace. Keep `vercelOidc()` as a separate service principal for trusted Vercel-to-Vercel operations if needed; it is not customer identity. Keep `localDev()` limited to local development. Replace `placeholderAuth()` only after JWT verification and tenant membership checks are implemented and tested.
 
### Eve principal and tenant mapping

For every request:
1. Validate the Better Auth session server-side from the request headers. Never trust a browser-supplied user ID, tenant ID, role, or email as identity.
2. Resolve the selected organization from the verified session and check an active membership in the database.
3. Return an Eve SessionAuthContext with principalType: user, a stable issuer, a global user subject, and the verified tenant ID in attributes.
4. Use a tenant-scoped principal ID derived from the durable membership identity (or another collision-safe stable user+tenant key). This makes Eve's existing session-member check distinguish the same human operating in two different organizations. Preserve the global user ID separately as subject.
5. Reject requests when the membership is missing, suspended, or revoked.

This is deliberately stricter than using a global user ID as the only Eve principal: a person who belongs to two organizations must not be able to access an organization A session while presenting organization B as the active tenant.

Eve's session membership check protects built-in session read/stream/continue/control routes. The application still owns tenant checks for custom routes, workspace/resource lookups, tool execution, and any resource shared across sessions. Never let a model argument choose the tenant. Tools derive tenant and user from ctx.session.auth.current.

Keep vercelOidc() as a separate service principal for trusted Vercel-to-Vercel operations if needed. Do not treat it as a customer identity or give it broad customer-facing access. Keep localDev() only for local development. Remove placeholderAuth() when the verified application authenticator is ready, not before.

## Data model boundaries

Neon Managed Better Auth owns its provider-managed identity tables in `neon_auth`. Do not recreate, modify, or couple application migrations to undocumented provider table internals. The first application migration is `db/migrations/0001_application_foundation.sql`; it creates:

- tenants and application-owned tenant memberships keyed by the verified Better Auth subject; the migration intentionally does not duplicate provider-managed users, sessions, accounts, or verifications.
- workspaces: tenant owner, repository binding, revision, fencing counter, active operation, lease expiry, and last known-good checkpoint.
- agent_sessions: Eve session ID, tenant ID, creator user ID, tenant-scoped principal ID, workspace ID, and lifecycle status. Session access remains additionally guarded by Eve's built-in member check.
- operations: stable operation ID, canonical payload hash, tenant/workspace/session, approval reference, status, attempt count, fencing token, timestamps, and bounded result/artifact references. Unique key on tenant + workspace + operation ID.
- approvals: exact action/snapshot hash, requester, decision, responder, decision time, and expiry.
- quota_reservations: tenant/user, resource class, amount, operation ID, and terminal release status.
- audit_events: bounded records for identity, approvals, operation transitions, external side effects, cleanup, and results. Append-only behavior still requires database-role grants and application enforcement.

Every workspace/resource query must include tenant scope in the database predicate. Foreign keys and unique constraints should enforce relationships where possible. Do not fetch globally and filter by tenant in application memory.

## Concurrency and replay rules

- The operation ledger is the idempotency authority. A repeated operation ID with the same canonical payload hash returns or reconciles the same logical operation. Reuse with a different payload hash fails closed.
- Acquire workspace ownership transactionally and issue a monotonically increasing fencing token. A lease without fencing is insufficient because an expired worker may continue running.
- A stale fencing token must be rejected by the mutation boundary. If an old sandbox actor cannot be proven stopped, quarantine/recreate the workspace from a verified checkpoint before granting a new writer.
- Capture an immutable workspace snapshot behind a writer barrier. Bind approval and execution to its manifest digest, repository commit, tool/command, dependency bundle, and limits.
- Persist operation intent before creating billable external resources. Reconcile ambiguous commits before retrying. Cancellation is not proof of cleanup.
- Reserve quotas in the same transactional authority before starting billable work. Release only after terminal state and cleanup are verified.

## Alternatives considered

- **Render Postgres:** technically viable, but the agent runs on Vercel. A Render database would introduce cross-provider networking, separate account/billing configuration, and external connection management without a current Render database to reuse.
- **Clerk:** mature hosted identity and a strong option if the product needs polished prebuilt sign-in UI quickly. It introduces a separate identity vendor and still requires application tenant/resource authorization. Revisit if the frontend requires hosted identity features beyond Better Auth.
- **Auth.js:** capable application session layer, but Better Auth is the current preferred option for a standalone TypeScript backend with integrated organization features and a direct server API.
- **Redis/Upstash locks:** not selected as the correctness authority. Database transactions already provide the atomicity required for operation and workspace claims; a second distributed-lock system would add failure modes.

## Provisioning and release gates

The Neon Free plan is connected to the Vercel project. No paid plan or additional billable resource has been authorized. Confirm the actual region, default branch, retention, backups, and project limits before relying on the database for production data.

1. Confirm Neon project region, default branch, branch/backup/retention settings, and the exact environment-to-branch mapping.
2. Run a compatibility spike for Managed Better Auth JWT transport, JWKS signature/issuer/audience validation, key rotation, browser cookie/origin behavior, and Eve's AuthFn.
3. Add reviewed application-schema migrations and a transactional database adapter; use the pooled URL for normal workloads and the direct URL for migrations or operations that require it.
4. Prove tenant membership revocation, cross-tenant session denial, concurrent operation claims, fencing, replay recovery, and atomic quotas against the real database.
5. Only then replace placeholderAuth() for customer traffic.

Until those gates pass, the current service remains a prototype behind service-level authentication. No public customer access, concurrent workspace writes, or general project execution is authorized.
