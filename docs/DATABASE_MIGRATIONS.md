# Database migrations

## Current state (2026-12-25)

- The authorized Neon Preview target is project `still-sun-84911556`, branch `preview/feat/android-native-client-final` (`br-soft-lab-bo3vkdfp`), database `neondb`, PostgreSQL 17.12.
- Migrations `0001` through `0014` are applied to that exact Preview branch. The migration ledger was verified through `0014_signed_tenant_rls_boundary`.
- A recovery branch, `recovery/pre-0012-0014-2026-12-25` (`br-morning-violet-bog3wepn`), was created before migrations 0012–0014 and remains retained.
- The Preview `app` schema contains 30 application tables. All 30 have RLS enabled and FORCE RLS, with 120 policies installed. All 30 tables and the `app` schema are owned by `ed_table_owner`.
- `ed_runtime_login` is a non-superuser, NOBYPASSRLS login with no CREATEDB/CREATEROLE capability. It inherits only `ed_runtime` and has intended runtime grants across 29 application tables. It cannot access the signing-key schema or migration ledger.
- `ed_worker_login` is a non-superuser, NOBYPASSRLS login with no CREATEDB/CREATEROLE capability. It inherits only `ed_worker_runtime` and can SELECT/UPDATE only `app.sprites_exec_termination_outbox` among application tables.
- One active 32-byte database-context signing key is installed under key ID `preview-20261225-a`. A valid signed subject context was accepted by the runtime policy helper; an invalid signature was denied. Synthetic test fixtures were removed and verified absent.
- Vercel Preview has five variables scoped to Git branch `feat/preview-tenant-db-boundary`: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DATABASE_WORKER_URL`, `DATABASE_CONTEXT_ACTIVE_KEY_ID`, and `DATABASE_CONTEXT_SIGNING_KEYS`. Sensitive values were not read back. All three database URLs use the direct Neon endpoint because pooling is disabled.
- The credentials and signing key are provisioned, but **no Vercel Preview deployment has been triggered**. Application startup, request-level authorization, worker execution, and post-deployment health checks have not been exercised with the deployed app.
- Neon retains platform-managed `cloud_admin` ADMIN OPTION memberships from `engineering_director` to the two login roles, with `SET OPTION=false`. Neither application login can assume an administrative or owner role. The grantor is platform-managed and the available SQL identity cannot revoke these memberships.
- Platform CI [run 51741655199](https://github.com/lebowskism-beep/engineering-director/actions/runs/51741655199) passed on application-code head `ab4639c1e6274fa752c058f9c7c7f9cd4d2bf773`, including migration, signed-context/forced-RLS, typecheck, unit, build, smoke, and durable workflow recovery checks. CI does not establish live Neon application acceptance.
- Production has not been migrated, reconfigured, or deployed.

### Historical migration incident

On 2026-12-24, an earlier guarded migration invocation selected a shared legacy connection variable and applied the initial migration bundle to the default `main` branch of the legacy `neon-engineer` Neon project. No rollback was attempted because the migrations were additive and destructive reversal was unsafe. The legacy connection variables were removed from Preview scope while preserving Production scope. This incident is historical and is not the current Preview target described above.

Neon Managed Better Auth owns the separate `neon_auth` schema. Application migrations must not modify provider-managed tables.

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
- row-level security or least-privilege runtime roles in the initial migration set (0001–0011); migration `0014_signed_tenant_rls_boundary.sql` adds forced RLS and restricted runtime roles, verified on the authorized Preview branch. Production has not been migrated or accepted for this boundary;
- append-only audit enforcement through database grants;
- Live Neon Managed Better Auth token/JWKS verification or browser sign-in integration;
- backup verification, migration rollback, or live Neon integration tests.

Do not enable customer traffic, concurrent workspace writes, or project execution based only on the presence of these tables.


## Durable orchestration lifecycle history

Migration `0024_orchestration_activity_events.sql` adds an append-only, tenant/workspace-scoped lifecycle ledger for orchestration creation and status transitions. A narrowly privileged trigger function writes events; authenticated runtime sessions can read only within their workspace and cannot mutate the ledger. Actor attribution intentionally remains `system` until trusted actor identity is propagated through every orchestration mutation path. CI applies and tests this migration on disposable PostgreSQL. This does not authorize or imply a live Preview or Production migration.
