# Database migrations

## Current state

- Neon Postgres is connected to the Vercel project through the Marketplace Free plan.
- The first application migration is `db/migrations/0001_application_foundation.sql`.
- Migration `0012_durable_task_activity_events.sql` adds an append-only, tenant/workspace/orchestration/task-scoped activity ledger. Database triggers record task creation and committed status transitions in the same transaction as each task write. Events contain bounded status metadata, not task objectives, prompts, credentials, or model output. PostgreSQL integration coverage verifies creation, retry, lease transitions, and terminal outcomes. Migration 0012 is committed but has not been applied to Neon Preview.
- Migration `0013_unverified_worker_actor_attribution.sql` replaces the activity trigger function so database-generated task events use `actor_kind = 'system'` and `actor_ref = NULL` until a task-scoped worker identity is independently authenticated and verified by the database. It deliberately does not infer a worker actor from the caller-supplied `lease_owner` label and does not rewrite historical append-only events. Migration 0013 is committed but has not been applied to Neon Preview.
- The Platform CI workflow applies migrations 0001 through 0013, then runs the SQL and application integration checks against its disposable PostgreSQL 17 service. The successful run on commit `f44bba8d966ebfdbd2251ce8391fe9ca6e5c3995` (2026-12-24) verifies this migration sequence in CI only; it is not evidence that 0010 through 0013 have been applied to either Neon database.
- The migration bundle 0001 through 0009 is applied to the intended isolated Vercel Preview branch `preview/feat/android-native-client-final` in `engineering-director-preview-isolated`. Read-only verification confirmed all nine migration IDs with SHA-256 checksums and 17 application tables; Neon Auth's managed schema remains present.
- **Latest data-state correction (2026-12-24 05:30 UTC):** the isolated Preview branch is no longer empty. Read-only counts show 1 tenant, 1 active membership, 4 workspaces, 1 tenant-creation request, 4 workspace-creation requests, and 5 audit events. Agent sessions, approvals, operations, quota reservations, user preferences, workspace snapshots, Sprites processes, output chunks, output-usage rows, and termination-outbox rows are all zero. The provenance of the tenant/workspace/audit records was not established during this inspection. They were not modified or deleted. This supersedes the earlier statement that all 16 non-ledger application tables were empty.
- Separate incident: the same bundle was initially applied to the default `main` branch of the legacy `neon-engineer` Neon project because a shared Preview/Production connection variable took precedence. The migration-time read-only verification found all 16 non-ledger application tables empty there. No rollback was attempted. The legacy connection variables were removed from Preview scope while preserving Production scope.
- A request-scoped transaction adapter and Neon Managed Better Auth AuthFn are implemented, but neither has been exercised against the connected Neon database.
- A guarded, checksum-aware migration runner is implemented. The initial 2026-12-24 execution selected the legacy shared `POSTGRES_URL_NON_POOLING` variable and migrated the legacy `neon-engineer` default branch. After removing that variable's Preview scope and adding a required exact hostname pin, a subsequent execution migrated the intended isolated Preview branch. Both databases have nine checksummed migration records. No rollback was attempted on the legacy branch because the migrations are additive and destructive reversal would be unsafe.
- Neon Managed Better Auth owns the separate `neon_auth` schema. Application migrations must not modify provider-managed tables.

## Guarded migration command

A separate migration runner is available as `pnpm db:migrate`. It is intentionally not part of application startup or deployment.

- It accepts `POSTGRES_URL_NON_POOLING` or the Vercel/Neon integration's `DATABASE_URL_UNPOOLED` direct connection variable, preferring the explicit migration variable when both are present; pooled endpoints are rejected.
- Every execution requires `MIGRATION_EXPECTED_DATABASE_HOST` to exactly match the hostname in the direct connection URL. Preview and Development targets both fail closed if the host pin is missing or mismatched.
- It requires an explicit `MIGRATION_TARGET=development` or `MIGRATION_TARGET=preview`. Production is rejected by the runner.
- Without `APPLY_MIGRATIONS=true`, it reports a dry-run plan and does not open a database connection.
- Applying also requires `MIGRATION_ACK=I_HAVE_VERIFIED_THE_NEON_BRANCH`. Set this only after independently confirming the Neon project, branch, and Vercel environment mapping.
- It takes a session-level PostgreSQL advisory lock, refuses unknown migration records, and stores a SHA-256 checksum after applying each migration. Missing or changed checksums fail closed for manual reconciliation.
- The runner never chooses a database target or prints credentials. Its explicit target label is not proof of database identity; the required hostname pin is checked before opening a connection. Production remains an unsupported target.

The migration command has been run against both the legacy default `main` branch (incident described above) and the intended isolated Preview branch. CI applies SQL to its disposable PostgreSQL 17 service.

## Migration safety requirements

Before applying any migration:

1. Confirm the target Neon project, branch, region, Vercel environment mapping, and exact endpoint hostname. For every environment, set `MIGRATION_EXPECTED_DATABASE_HOST` to the selected branch's direct endpoint hostname and require an exact match before opening a database connection. Never infer that Preview and Production point to isolated databases merely because they have separate environment-variable targets.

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

Migrations `0004_sprites_exec_registry.sql` through `0009_sprites_exec_termination_outbox.sql` define tenant-scoped Sprites process identity, lifecycle state, output offset, attach lease, quota, retention, and durable termination intents. They deliberately do not store command text, environment values, stdout/stderr payloads, credentials, or customer files. These migrations are applied to both the legacy `main` branch (incident described above) and the intended isolated Preview branch. At migration time, the new application tables were empty; the current Preview data-state counts are recorded above.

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
