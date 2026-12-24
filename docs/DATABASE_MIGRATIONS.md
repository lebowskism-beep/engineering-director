# Database migrations

## Current state

- Neon Postgres is connected to the Vercel project through the Marketplace Free plan.
- The first application migration is `db/migrations/0001_application_foundation.sql`.
- The migration is committed to Git but **has not been applied** to Neon.
- A request-scoped transaction adapter and Neon Managed Better Auth AuthFn are implemented, but neither has been exercised against the connected Neon database.
- A guarded, checksum-aware migration runner is implemented. No runtime least-privilege database role, row-level security policy, or live Neon transaction test is implemented. Read-only inspection on 2026-12-23 found no `app` schema or `app.schema_migrations` table on the connected `engineering-director-preview` project's `preview` branch.
- Neon Managed Better Auth owns the separate `neon_auth` schema. Application migrations must not modify provider-managed tables.

## Guarded migration command

A separate migration runner is available as `pnpm db:migrate`. It is intentionally not part of application startup or deployment.

- It accepts `POSTGRES_URL_NON_POOLING` or the Vercel/Neon integration's `DATABASE_URL_UNPOOLED` direct connection variable, preferring the explicit migration variable when both are present; pooled endpoints are rejected.
- It requires an explicit `MIGRATION_TARGET=development` or `MIGRATION_TARGET=preview`. Production is rejected by the runner.
- Without `APPLY_MIGRATIONS=true`, it reports a dry-run plan and does not open a database connection.
- Applying also requires `MIGRATION_ACK=I_HAVE_VERIFIED_THE_NEON_BRANCH`. Set this only after independently confirming the Neon project, branch, and Vercel environment mapping.
- It takes a session-level PostgreSQL advisory lock, refuses unknown migration records, and stores a SHA-256 checksum after applying each migration. Missing or changed checksums fail closed for manual reconciliation.
- The runner never chooses a database target, prints credentials, runs automatically during deploy, or applies migrations to Production.

The migration command has not been run against Neon. Migrations 0001 through 0009 are committed in the PR chain, but no application migration is recorded on the connected Preview project. CI applies the SQL only to its disposable PostgreSQL 17 service.

## Migration safety requirements

Before applying any migration:

1. Confirm the target Neon project, branch, region, and Vercel environment mapping. Never infer that Preview and Production point to isolated databases merely because they have separate environment-variable targets.

Neon's Vercel integration documentation says Production uses the branch selected at connection time (or the project default), while Preview deployments receive per-Git-branch `preview/<git-branch>` child branches parented from the default branch. The current Vercel environment-variable inventory does not identify the exact branch mapping, so inspect the Neon Console before selecting a migration target. Reference: https://neon.com/docs/guides/neon-managed-vercel-integration.
2. Confirm backup/restore capability and take a recoverable checkpoint for any environment containing data.
3. Use the direct, non-pooled connection for migration execution. Do not expose connection strings in logs, chat, CI output, or source control.
4. Run migrations from a controlled, reviewed migration runner. The runner must acquire a migration lock, check `app.schema_migrations`, execute one migration transactionally, and record its ID in the same transaction.
5. Stop on an unknown migration state, checksum mismatch, partial application, or unexpected existing schema. Do not attempt automatic destructive repair.
6. Verify the resulting schema and constraints with read-only catalog queries before application code is allowed to use it.

## Initial migration contents

`0001_application_foundation.sql` creates the application-owned schema:

- tenants and active/suspended/revoked membership records;
- tenant-owned workspaces and Eve session mappings;
- approvals bound to action hashes;
- operations with tenant/workspace idempotency keys and payload hashes;
- quota reservations;
- bounded audit events.

Composite foreign keys bind workspace, session, approval, operation, and membership references to the same tenant. This is a database integrity boundary, not a replacement for authenticated request authorization. Every runtime query must still include a tenant predicate derived from verified identity.

## Sprites exec recovery registry

Migrations `0004_sprites_exec_registry.sql` through `0009_sprites_exec_termination_outbox.sql` define tenant-scoped Sprites process identity, lifecycle state, output offset, attach lease, quota, retention, and durable termination intents. They deliberately do not store command text, environment values, stdout/stderr payloads, credentials, or customer files. These migrations are committed but have not been applied to Neon.

The schema alone does not implement atomic claims or offset advancement. A repository adapter must use version-checked SQL updates/transactions and must bind every lookup to the verified tenant and Eve session. Do not use this table as a reason to claim process recovery is complete.

## Not yet production-ready

The initial migration does not itself provide:

- a transactional writer/lease implementation or fencing enforcement;
- automatic idempotency reconciliation after interrupted external side effects;
- row-level security or least-privilege runtime roles;
- append-only audit enforcement through database grants;
- Live Neon Managed Better Auth token/JWKS verification or browser sign-in integration;
- backup verification, migration rollback, or live Neon integration tests.

Do not enable customer traffic, concurrent workspace writes, or project execution based only on the presence of these tables.
