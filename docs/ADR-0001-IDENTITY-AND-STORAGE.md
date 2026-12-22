# ADR 0001: Identity and Transactional Storage

- **Status:** Proposed default, not provisioned or implemented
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
- No Vercel Marketplace storage/auth integration or database has been provisioned.

## Proposed default

### Database: Neon Postgres through Vercel Marketplace

Use Neon Postgres as the transactional source of truth, provisioned through the Vercel Marketplace after reviewing the actual available plans, region, retention, backups, connection limits, and price with the account owner.

Reasons:
- Native Vercel Marketplace path and automatic project environment-variable wiring.
- PostgreSQL transactions, constraints, row locks, and conditional updates are suitable for operation claims, workspace writer coordination, fencing tokens, and atomic quota reservations.
- The same database can store identity/session records, organizations and memberships, workspaces, operation ledger entries, approval evidence, quotas, and audit events.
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

### Identity: Better Auth, backed by the same Postgres database

Use Better Auth as the provisional application identity layer, subject to a short implementation spike proving compatibility with the Eve channel runtime.

Reasons:
- TypeScript and framework-agnostic; does not require the product to become a Next.js application.
- Owns user accounts, sessions, password/social sign-in, and organization membership in the same Postgres database.
- Avoids introducing a second hosted identity vendor before the product has a customer-facing frontend.
- The Eve channel can call Better Auth's server-side session API using the incoming request headers and map only a verified session to a user principal.

Host Better Auth's standard Request/Response catch-all handler on the dedicated web/API service at its configured base path (normally `/api/auth/*`). Do not replace or wrap Eve's built-in session protocol with the Better Auth handler. Eve's `eveChannel()` authentication function should independently verify the Better Auth session from the incoming request headers, resolve active tenant membership, and construct the tenant-scoped Eve principal. This keeps browser sign-in routes and agent session transport separate while allowing both services to share the same database.

Eve custom channels define their own app URL paths; their paths are not prefixed by the channel filename. Do not place authored routes inside the framework-owned `/eve/v1/*` namespace, which is reserved for Eve's protocol. On Vercel, custom channel endpoints outside the generated `/eve/v1/*` transport paths are not published automatically; explicitly route each intended endpoint to the generated Eve service using the supported Vercel service configuration. The web/API service must own the Better Auth base path and explicitly handle its catch-all route. Keep the built-in Eve channel and its route guards intact. An alternative composition that hosts Better Auth inside an Eve custom channel is not the default and requires proof that Eve's route matcher supports the complete catch-all method/path contract, cookies, origin checks, and callbacks.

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

Initial migrations should cover:

- users, sessions, accounts, verifications, and organization/membership tables required by Better Auth.
- workspaces: tenant owner, repository binding, revision, fencing counter, active operation, lease expiry, and last known-good checkpoint.
- agent_sessions: Eve session ID, tenant ID, creator user ID, tenant-scoped principal ID, workspace ID, and lifecycle status. Session access remains additionally guarded by Eve's built-in member check.
- operations: stable operation ID, canonical payload hash, tenant/workspace/session, approval reference, status, attempt count, fencing token, timestamps, and bounded result/artifact references. Unique key on tenant + workspace + operation ID.
- approvals: exact action/snapshot hash, requester, decision, responder, decision time, and expiry.
- quota_reservations: tenant/user, resource class, amount, operation ID, and terminal release status.
- audit_events: append-only bounded records for identity, approvals, operation transitions, external side effects, cleanup, and results.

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

The repository is linked to a Vercel project. The account owner has authorized Vercel project creation, but database/identity Marketplace provisioning remains a separate cost-bearing decision until the actual offer and price are reviewed.

1. Review the available Neon Marketplace plans, region, retention, backup, connection limits, and price before accepting a specific offer.
2. Add the database connection only to the intended project/environment. Never copy connection strings into Git or logs.
3. Run an isolated compatibility spike for Better Auth session lookup from Eve's custom AuthFn, the auth route, cookie/origin rules, and Neon interactive transactions.
4. Prove tenant membership revocation, cross-tenant session denial, concurrent operation claims, fencing, replay recovery, and atomic quotas against the real database.
5. Only then replace placeholderAuth() for customer traffic.

Until those gates pass, the current service remains a prototype behind service-level authentication. No public customer access, concurrent workspace writes, or general project execution is authorized.
