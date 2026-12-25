# Tenant Database Isolation Review

**Current status (2026-12-25):** Migrations 0012–0014 are applied to the specifically authorized Neon Preview branch. All 30 application tables have RLS enabled and forced, with 120 policies. Restricted runtime and worker logins, the private signing key, and five branch-scoped Vercel Preview variables are provisioned. Direct Neon checks confirm that valid signed context is accepted and invalid context is denied. **No Preview application deployment has been triggered**, so application startup, request-level authorization, worker execution, and post-deployment health checks remain unverified. The initial findings and rollout notes below are historical; the latest verified state is recorded at the end of this document.

## Initial Preview findings (historical, before migrations 0012–0014)

Read-only inspection of Neon Preview project `still-sun-84911556`, branch `br-soft-lab-bo3vkdfp`, database `neondb`, found:

- The application schema contains 29 tables.
- All 29 tables are owned by the login role `engineering_director`.
- Row-level security is disabled on all 29 tables; no application RLS policies exist.
- The `engineering_director` role has `CREATEROLE`, `CREATEDB`, and `BYPASSRLS`.
- The role has all ordinary table privileges, including `TRUNCATE`, on every application table.
- `schema_migrations` is accessible to the same role used by application transactions.
- This is not merely a missing-policy issue. Enabling RLS while retaining the current owner/BYPASSRLS runtime identity would not enforce the policies.

These observations apply to the inspected Preview branch only. They are not a claim about Production.

## Existing application trust boundary

The request authenticator verifies Neon Managed Auth EdDSA tokens, resolves the subject, checks active application membership, and creates an Eve principal whose identity includes tenant and user subject. The database membership lookup is therefore part of the authorization decision, not an identity-provider-only check.

However, `withDatabaseTransaction` currently accepts a database callback and timeout options only. It does not accept or establish a verified user, tenant, workspace, or worker context in PostgreSQL. Most authorization is enforced by explicit SQL predicates in application code.

A blanket policy based on a freely caller-set custom PostgreSQL setting would be unsafe: the runtime role could set another tenant's value itself. A policy that merely checks `current_setting('app.tenant_id')` would convert a missing application predicate into a spoofable database boundary.

## Table classes that require different policies

The 29 tables do not share one uniform tenant key:

- **Tenant-owned:** most application tables have `tenant_id`; several also have `workspace_id`.
- **Tenant directory:** `tenants` has no `tenant_id` column. Reads must be limited to tenants for which the verified subject has active membership.
- **Membership authority:** `tenant_memberships` is tenant-keyed and is the application's authorization source. Revocation and membership lookup need carefully scoped access.
- **Pre-tenant bootstrap:** `tenant_creation_requests` is keyed by verified `user_subject`; its `tenant_id` is nullable while a request is pending. First-tenant creation cannot depend on an already-existing tenant context.
- **User-owned:** `user_preferences` has `user_subject`, not `tenant_id`; it needs subject isolation rather than tenant isolation.
- **Global operational metadata:** `schema_migrations` must be owned and writable only by the migration identity.
- **Tenant-scoped execution records:** Sprites process, output, quota, and termination tables are tenant-keyed but not workspace-keyed. They still require tenant enforcement and worker-specific capabilities.

## Required architecture before enabling RLS (historical design checklist)

1. **Separate identities.** Use a non-login migration owner for schema changes and a restricted runtime login that neither owns application tables nor has `BYPASSRLS`, `CREATEROLE`, or `CREATEDB`. The application runtime must not be able to alter policies, triggers, or migration metadata.
2. **Establish trusted transaction context.** Context must be derived from a verified identity and an active membership check. Do not trust raw request headers, Eve tool arguments, or unsigned custom GUC values. Evaluate a short-lived, signed transaction-context envelope or an equivalent database-verifiable mechanism. Bind it to subject, tenant, optional workspace, context type, expiry, and audience. Keep signing material inaccessible to the runtime database role and protect its rotation.
3. **Handle non-tenant paths explicitly.** Define distinct least-privilege contexts for unaffiliated identity lookup, tenant selection, first-tenant bootstrap, user preferences, and background workers. Bootstrap must be a narrow capability, not a generic tenant bypass. Worker contexts must be constrained to their intended operation and tenant.
4. **Propagate context explicitly.** Update the transaction boundary and every database call path. A transaction without a valid context must fail closed for protected tables. Do not rely on ambient process state or a session-level setting that can leak across pooled connections.
5. **Apply policies table by table.** Use tenant predicates for tenant-owned records, membership-backed visibility for tenant directory rows, subject predicates for user-owned rows, and no runtime access to migration metadata. Use `FORCE ROW LEVEL SECURITY` where appropriate after role ownership is separated. Review trigger and security-definer function behavior under the restricted role.
6. **Reduce grants independently of RLS.** Grant only required SELECT/INSERT/UPDATE/DELETE operations. Revoke runtime DDL, TRUNCATE, trigger, and migration-ledger privileges. Keep append-only audit/event tables non-mutating for runtime roles.
7. **Prove the boundary in PostgreSQL.** Tests must use the actual restricted runtime role, not the migration owner. Cover positive access, cross-tenant reads and writes, wrong-workspace access, membership revocation, user-preference isolation, bootstrap races/retries, worker scope, trigger side effects, and denial when context is missing, expired, malformed, or tampered with.
8. **Roll out with recovery.** Build and test the migration on disposable PostgreSQL first. Verify the exact Preview branch, role ownership, grants, and rollback/recovery procedure before any Preview mutation. Do not migrate Production as part of this work.

## Release acceptance

Database-enforced tenant isolation remains a release blocker until the restricted runtime identity and all PostgreSQL isolation tests pass. Application-level tenant filters are valuable defense in depth but are not a substitute for this database boundary.

No Preview database changes, credential changes, migrations, deployments, or Production operations were performed during this review.


## Transaction and authentication propagation findings

Inspection of the exact PR head confirms:

- `authenticateNeonUser()` verifies the bearer token and returns the provider subject, but does not establish a PostgreSQL identity context.
- `neonManagedAuth()` resolves tenant membership in its own database transaction. Workspace selection and optional model preference resolution use additional transactions.
- The authenticated Eve principal carries tenant and subject attributes. `requireTenantCaller()` and `requireWorkspaceCaller()` read those attributes from the Eve session; they do not themselves establish database context.
- `withDatabaseTransaction()` currently accepts only a SQL callback and timeout options. It begins a serializable transaction and sets statement/lock timeouts, but does not accept or establish a verified subject, tenant, workspace, or worker identity.
- Domain operations such as workspace provisioning, agent-session registration, and operation claiming re-check active membership inside the transaction that performs the protected write. That same-transaction check is valuable and must remain during an RLS rollout.
- Tenant creation is special: when the authenticated subject has no active memberships, `resolveDefaultTenantMembership()` creates the first personal tenant inside a transaction. That path cannot require a pre-existing active tenant.
- The current transaction runner uses `DATABASE_URL` for ordinary work. The separate advisory-lock runner uses `DATABASE_URL_UNPOOLED`. The migration runner prefers `POSTGRES_URL_NON_POOLING`, then falls back to `DATABASE_URL_UNPOOLED`.

### Consequences for the implementation

1. Do not treat the Eve principal or an earlier middleware membership lookup as a database transaction context. Each protected transaction must establish its own context from trusted server-side identity and must revalidate membership in that transaction where authorization depends on membership.
2. Add an explicit, discriminated transaction-context type. User contexts carry verified subject plus selected tenant and optional workspace. Bootstrap contexts carry only the verified subject and a narrowly fixed bootstrap capability. Worker contexts must identify a specific service operation and tenant scope. No context means no access to protected application rows.
3. Do not accept context values from SQL arguments supplied by model tools or request payloads. Derive them from verified auth/session objects or from a separately authenticated worker identity.
4. A candidate database-verifiable envelope is a short-lived HMAC over a canonical, versioned payload containing subject, tenant, workspace, context kind, audience, issue time, expiry, and nonce. The signing key must be available only to the trusted server process; the verifier must read its key from a private database object that the runtime role cannot read or modify. A fixed, pinned-search-path security-definer function can verify the signature and set transaction-local context. The runtime role must not be able to call any helper that accepts an arbitrary signing key or bypasses signature verification.
5. Before selecting HMAC as the implementation, prove the required ownership model on disposable PostgreSQL: a narrowly privileged non-login function owner, private key storage, pinned security-definer functions, safe key rotation, and no runtime ability to alter the verifier or read the key. Neon role creation and schema grants must be tested rather than assumed to support this split. If that model cannot be established cleanly, stop and evaluate a supported database-native alternative rather than weakening the signature check.
6. The HMAC context is defense against spoofable tenant settings and accidental query omissions. It does not protect against compromise of the trusted application process that holds the signing key. Continue parameterized SQL, input validation, same-transaction membership checks, least privilege, and operational secret protection.
7. Membership revocation must be checked against the live membership row in the protected transaction. A signed context is proof of what the server authenticated, not a permanent membership grant. Keep appropriate row locks or transaction isolation to define the revocation race.
8. Keep migration execution on its separate identity. Never let ordinary runtime transactions fall back to a migration connection string. The advisory-lock connection must also be the restricted runtime identity, or be replaced with an explicitly scoped lock mechanism.

### Known unresolved design questions

- Whether Neon can create a dedicated non-login verifier role with only the required access and ownership, without inheriting `neon_superuser`.
- Whether `pgcrypto` can be installed and owned under the intended migration/verifier split on the target Neon plan and branch.
- How worker and scheduled-job credentials are authenticated and how their task/tenant scopes are minted.
- Whether every API, agent tool, workflow callback, maintenance job, and storage metadata transaction can be enumerated and routed through the context-aware transaction runner.
- How user-only lookups (membership discovery and preferences) operate before a tenant is selected without granting broad cross-user visibility.

These questions must be resolved with an executable PostgreSQL prototype and negative tests before adding production RLS policies.


## Preview table-to-policy inventory

The following classification comes from read-only inspection of the Preview `app` schema at migration level 0011. It records the row ownership dimensions, not a claim that workspace membership is a separate authorization boundary today.

| Policy class | Tables | Required visibility rule |
| --- | --- | --- |
| Tenant-owned, workspace-associated | `agent_orchestrations`, `agent_sessions`, `agent_task_dependencies`, `agent_tasks`, `approvals`, `audit_events`, `caretaker_artifacts`, `caretaker_runs`, `knowledge_insights`, `knowledge_snapshots`, `model_candidate_evaluations`, `operations`, `project_memory_records`, `training_datasets`, `training_examples`, `training_experiments`, `workspace_snapshots`, `workspaces`, `workspace_creation_requests` | Tenant membership is the database row boundary. Preserve existing workspace predicates and relationship checks in application operations. Some rows, including audit and workspace-creation records, have nullable workspace identifiers. |
| Tenant-owned, no workspace column | `quota_reservations`, `sprites_exec_output_chunks`, `sprites_exec_output_usage`, `sprites_exec_processes`, `sprites_exec_termination_outbox` | Tenant context is mandatory. Worker operations need explicit tenant-scoped capabilities; do not grant broad cross-tenant worker access by default. |
| Subject-owned or bootstrap | `tenant_creation_requests`, `tenant_memberships`, `user_preferences` | User preferences and pre-tenant creation requests are scoped to the verified subject. Membership discovery must permit a subject to discover only their own memberships, while tenant member administration remains separately authorized. |
| Membership-derived directory | `tenants` | A user may read a tenant only when they have active membership in it. Tenant creation is a distinct bootstrap capability. |
| Migration-only | `schema_migrations` | No runtime read or write access. Migration identity only. |

The planned migration 0012 activity-event table is not present in this Preview snapshot because Preview is still at 0011. Its intended row boundary is tenant plus workspace plus task/orchestration relationship. It must be included in the final policy inventory before migration 0012 is applied to Preview.

### Important boundary distinction

The `workspace_id` column is a data relationship and application selection scope. The inspected schema does not define a separate workspace-membership relation. Therefore the first RLS layer should enforce tenant isolation and subject ownership without accidentally treating an optional workspace claim as a new authorization system. Workspace-specific access continues to require the existing workspace validation and relational integrity checks. If product requirements later introduce workspace-specific membership, that is a separate schema and policy change.


## Disposable PostgreSQL proof completed (2026-12-24)

**Evidence:** Platform CI run [51677828534](https://github.com/lebowskism-beep/engineering-director/actions/runs/51677828534) passed on exact commit `2d48bb8a3c38758bcfbca36608431d41236af541`. The run executes `db/tests/tenant_context_isolation_proof.test.sql` against a disposable PostgreSQL service and rolls the entire proof back.

The proof now uses three distinct restricted roles:

- `isolation_proof_runtime`: no login, no superuser, no CREATEDB/CREATEROLE, no BYPASSRLS, no membership in either owner role.
- `isolation_proof_owner`: non-login verifier/function owner, no administrative attributes or BYPASSRLS. It can read the signing-key table but cannot modify it or create objects in the key schema.
- `isolation_proof_key_owner`: non-login key-table/schema owner, no administrative attributes or BYPASSRLS. Neither the runtime nor verifier owner can assume this role.

The membership table and protected documents table both use ENABLE ROW LEVEL SECURITY and FORCE ROW LEVEL SECURITY. The verifier owner has narrowly scoped membership read/row-lock policies; the runtime role has no direct membership-table access. The verifier is SECURITY DEFINER with a pinned search path. Runtime access is through the verifier's signed-context check.

The proof covers:

- No context yields no protected rows.
- A valid signed tenant context exposes only that tenant's rows.
- Altered payload with the original signature is rejected.
- Wrong audience, expired context, missing audience, missing timestamps, and malformed JSON are rejected.
- A previous signing key is accepted during the overlap window, then rejected after retirement.
- An unknown key ID is rejected.
- Live membership revocation invalidates an otherwise unexpired signed context.
- Runtime cannot read or modify signing keys, read membership records directly, create verifier/key objects, truncate protected data, or assume either owner role.

The SQL proof uses disposable test keys and test-only schemas. It does not install roles, keys, policies, or migrations in Neon Preview or Production. The bytewise XOR/OR MAC comparison avoids an early-exit comparison in the test function; this is not a claim that PL/pgSQL execution has been proven constant-time.

## Neon Preview role boundary before migration 0014 (historical findings)

Initial read-only inspection of Preview branch `br-soft-lab-bo3vkdfp` found that the current `engineering_director` login inherits `neon_superuser`, has effective CREATEDB/CREATEROLE/BYPASSRLS capability, and owns all 29 application tables. RLS remains disabled on those tables. The later temporary role probes described below did not alter the existing application role, grants, schemas, policies, credentials, or migrations.

Neon's current role documentation distinguishes schema-scoped `read_write` roles from the default administrative role and documents the API `no_login` attribute. It also warns that a passwordless role created without that setting may still have PostgreSQL `rolcanlogin = true`. Any role provisioning must therefore be verified from `pg_roles` and `pg_auth_members`, not inferred from a tool response. The application runtime role must be separate from the migration identity and must not own protected tables or inherit `neon_superuser`.

## Remaining work before application RLS (historical checklist)

The proof establishes a PostgreSQL security pattern, not a deployed application boundary. Still required:

1. Verify Neon role creation and effective grants on the isolated Preview branch.
2. Provision a restricted application runtime login separately from the migration identity.
3. Implement server-side HMAC context signing and explicit transaction-local context propagation for subject, tenant, bootstrap, and future worker paths.
4. Preserve same-transaction membership checks and row-lock behavior in domain operations.
5. Add and review an application migration that creates private key/verifier objects, transfers ownership, revokes broad runtime privileges, and applies table-specific RLS policies.
6. Exercise all authenticated routes, tools, workflows, and background jobs under the restricted role, including cross-tenant and revocation tests.
7. Verify Preview quota, backup/checkpoint, and recovery/rollback before any Preview migration or deployment.

The Platform CI and Android CI workflows both passed on `84219a98d37b7c6076d2cda8cc051cb9645e0a8b` (runs [51679605199](https://github.com/lebowskism-beep/engineering-director/actions/runs/51679605199) and [51679605223](https://github.com/lebowskism-beep/engineering-director/actions/runs/51679605223)). The universal and arm64 Android artifacts were downloaded and independently checked for archive integrity, ABI contents, DEX and JavaScript bundle presence, Preview OAuth configuration, absence of camera/microphone permission strings, and absence of the unverified Vercel API URL. They remain debug builds; physical-device and release-signing acceptance are still open.

## Neon Preview restricted-role probe completed (2026-12-24)

After both CI workflows passed on exact candidate `84219a9`, temporary roles were created on Preview branch `br-soft-lab-bo3vkdfp` using explicit `access: "read_write"` and `schemas: ["app"]`. The default administrative role mode was not used.

Two role modes were tested:

- A `no_login: true` role was confirmed in `pg_roles` as `rolcanlogin = false`.
- A `no_login: false` role was confirmed as `rolcanlogin = true`. Its generated password was not retained, displayed, or used.

Both roles had:

- `rolsuper = false`, `rolcreaterole = false`, `rolcreatedb = false`, and `rolbypassrls = false`.
- No memberships in `pg_auth_members`, including no membership in `neon_superuser`.
- `USAGE` but not `CREATE` on schema `app`.
- Zero owned application tables.
- SELECT, INSERT, UPDATE, and DELETE on all 29 existing `app` tables.
- No TRUNCATE privilege on any of the 29 tables.
- USAGE on the single application sequence; no sequence UPDATE privilege.

The aggregate privilege query confirmed 29/29 tables for each ordinary CRUD privilege, 0/29 for TRUNCATE, 0 owned tables, and 1/1 sequence USAGE. It also confirmed RLS is still disabled on all 29 tables.

All three temporary probe roles were deleted after inspection. A subsequent role inventory showed only the original `engineering_director` role, and a direct `pg_roles` query returned no probe roles. No existing role, application grant, schema, policy, credential, migration, or application data was changed.

### Interpretation

Neon supports the required basic restricted-role shape: a schema-scoped runtime role can be created with or without login, without `neon_superuser` membership, without administrative attributes, without table ownership, without schema CREATE, and without TRUNCATE.

This is a useful prerequisite, not an application security boundary yet. Because RLS is currently disabled, the probe role can still access every row in the 29 application tables. **Do not configure the application to use this role until table-specific RLS policies, verifier/key ownership, and actual restricted-role integration tests are complete.** The probe does not prove that the HMAC verifier ownership split, key rotation, or security-definer behavior has been implemented on Neon.

## Updated remaining work before application RLS (historical checklist)

1. Provision durable, separately scoped migration, verifier-owner, key-owner, and runtime identities. Verify effective grants and role memberships after every provisioning step.
2. Implement and test the Neon-specific verifier/key ownership split, including pinned SECURITY DEFINER behavior and key rotation. Do not assume the disposable PostgreSQL proof automatically transfers to Neon.
3. Complete signed transaction-context propagation for subject, tenant, bootstrap, and worker paths. Preserve live membership checks inside protected transactions.
4. Finish the call-site inventory across API routes, Eve tools, durable workflows, maintenance jobs, and storage metadata operations. Every protected transaction must use an explicit context.
5. Add table-specific RLS policies and reduce grants. Test cross-tenant reads and writes, revocation, bootstrap races, worker scope, trigger effects, and no-context denial using the actual restricted runtime role.
6. Verify the full Preview quota, recovery and rollback path before applying any Preview migration or deployment.

## Signed-context implementation checkpoint

The application-side HMAC envelope and transaction primitives now exist at this candidate:

- `src/db/signed-context.ts` defines short-lived, versioned, audience-bound contexts for `subject`, `bootstrap`, and `tenant` identities. Tenant contexts may include a workspace identifier. The envelope includes a nonce and signed key identifier.
- Signing uses an active key plus at most one configured overlap key. Configuration, subject, UUID, key encoding, and clock bounds are validated before signing.
- `src/db/transaction.ts` exposes a context-aware transaction runner that signs before acquiring a connection and installs the envelope with parameterized, transaction-local `set_config` calls.
- `setDatabaseTransactionIdentityContext` supports replacing a subject context with a tenant context inside the same transaction after membership resolution.

The implementation is not yet an application authorization boundary:

- Existing authenticated routes, agent tools, orchestration operations, and background jobs have not been comprehensively migrated from the legacy transaction runner.
- The context union does not yet include a worker/service identity. Worker execution must not be represented as a user or bootstrap context.
- The disposable PostgreSQL proof covers tenant-context signature verification, key isolation, active/previous key handling, and tenant RLS behavior. It now also verifies that correctly signed `subject` and `bootstrap` envelopes are rejected for tenant-row access. It does not yet prove the complete positive and negative policy semantics for subject-owned data, bootstrap operations, or worker capabilities.
- The Neon Preview branch has not yet had an equivalent verifier/key-owner proof. Neon-specific extension installation and security-definer ownership semantics remain unverified.
- No Preview or Production role, policy, migration, credential, or application-data changes have been made.

Accordingly, the HMAC design has passed a disposable PostgreSQL proof of its tenant-scoped core, but it is not ready for RLS rollout. The next gates are the Neon-specific verifier proof, explicit subject/bootstrap/worker database policies, complete transaction-callsite propagation, and negative tests using the actual restricted runtime role.

 
## Candidate verification update (2026-12-24, commit `dcee976adc8ac386b765e2715d68d02b7e0abeaf`)

Both CI workflows completed successfully on the exact candidate commit:

- Platform CI: run [51683878105](https://github.com/lebowskism-beep/engineering-director/actions/runs/51683878105), success. This includes typecheck, unit tests, application builds, the disposable PostgreSQL tenant-context proof, and durable workflow recovery checks.
- Android CI: run [51683878101](https://github.com/lebowskism-beep/engineering-director/actions/runs/51683878101), success. All 24 job steps completed, including universal and arm64 APK builds, merged-manifest permission checks, embedded Expo config checks, Preview OAuth configuration checks, keyboard mode, and ABI validation.

The Android artifacts were downloaded and independently inspected:

- Universal artifact archive SHA-256: `cb141fe74a3c0939665777b8223b83b0c662da4a1599b61fe571893dc7b4be6e`.
- arm64 artifact archive SHA-256: `89578d945cc780497619d7c537d8dfca650814b92c5b3d75bd875ca03c54a403`.
- Both outer ZIPs and nested APK ZIP structures passed integrity checks.
- Universal APK contains `arm64-v8a`, `armeabi-v7a`, `x86`, and `x86_64`; arm64 APK contains only `arm64-v8a`.
- Both embedded Expo app configs exclude camera and microphone permissions. CI independently verified the merged manifests also exclude those permissions.
- Both bundles contain the configured Preview OAuth client ID, auth URL, OAuth redirect URI, and resource audience; neither contains the unverified Preview Vercel API endpoint.
- These are debug APKs, not release-signed artifacts. Physical-device testing on this exact commit, token refresh, sign-out, and release-signing checks remain open.

The disposable PostgreSQL proof was strengthened on this candidate: a validly signed `subject` envelope and a validly signed `bootstrap` envelope are now explicitly tested against tenant-row access and must be rejected. This prevents a valid signature for a different context kind from being treated as tenant authorization. Platform CI passed with those negative cases.

The transaction-callsite audit also identified injected transaction-runner consumers that are not obvious from direct `withDatabaseTransaction` searches:

- `src/orchestration/durable-orchestration-store.ts`
- `src/sandbox/sprites/exec-process-adapter.ts`, wired through `agent/providers/sprites-sandbox.ts`
- `src/intelligence/project-memory-store.ts`

These are additional identity-propagation paths. The inventory is still being reconciled and is not declared complete. Existing authenticated routes, tools, workflow operations, and these injected consumers continue to use context-agnostic or legacy transaction paths. The signed-context implementation is not an active authorization boundary.

No Neon Preview or Production role, schema, extension, policy, credential, migration, or application-data changes were made for this candidate. Neon-specific verifier/key-owner proof, complete context propagation, actual restricted-role integration tests, physical-device verification, and release signing remain outstanding. PR #31 remains draft and unmerged.

## Expanded transaction-callsite inventory (2026-12-24, exact scan at `a4ff741b21c4a5728f396d5d6992bb5c2489f9ae`)

A targeted source scan examined all 141 production TypeScript/TSX files under `src/`, `agent/`, and `app/api/` at this exact candidate. Tests were excluded. The scan searched direct transaction-runner imports/usages, injected runner types, context-runner construction, and database connection configuration. This is a bounded source inventory, not a claim that every repository language, generated file, or runtime path has been audited.

### Direct legacy transaction-runner consumers found

- **Agent library/provider:** `agent/lib/workspace-operation.ts`; `agent/providers/sprites-sandbox.ts`.
- **Eve tools:** `agent/tools/create_durable_project_plan.ts`; `agent/tools/create_workspace.ts`; `agent/tools/get_workspace_checkpoint.ts`; `agent/tools/register_current_session.ts`; `agent/tools/run_command.ts`.
- **Internal/API routes:** `app/api/internal/sprites-termination-reconcile/route.ts`; `app/api/live/session/route.ts`; `app/api/local-model/status/route.ts`; `app/api/preferences/model/route.ts`; `app/api/tenants/route.ts`; `app/api/workspaces/route.ts`; `app/api/workspaces/[workspaceId]/route.ts`; `app/api/workspaces/[workspaceId]/orchestrations/route.ts`; `app/api/workspaces/[workspaceId]/orchestrations/[orchestrationId]/activity/route.ts`.
- **Shared services:** `src/auth/neon-managed-auth.ts`; `src/storage/workspace-snapshot-service.ts`.

These are not all equivalent authorization paths. For example, auth membership discovery and tenant bootstrap cannot require an already-selected tenant; workspace and orchestration operations must preserve same-transaction active-membership checks; the internal termination reconciler is a privileged background path and cannot inherit an ordinary user context by default. Each caller needs a specific context classification before migration.

### Injected transaction-runner consumers

The following components accept transaction runners or transaction-runner interfaces and therefore must be included even when a direct search for `withDatabaseTransaction` does not find their internal operations:

- `src/orchestration/durable-orchestration-store.ts`, constructed by `agent/tools/create_durable_project_plan.ts`.
- `src/intelligence/project-memory-store.ts`, whose operations re-check active workspace membership in the transaction.
- `src/sandbox/sprites/exec-process-adapter.ts`, wired through `agent/providers/sprites-sandbox.ts`. Its lease/output/termination work is a service path; the current worker ID is a lease-owner label, not authenticated service identity.
- `src/storage/workspace-snapshot-service.ts`, which accepts a transaction runner for snapshot metadata operations.

The first and fourth entries also have direct default wiring in their constructors/callers. The inventory must retain both the abstraction and the actual wiring path so future refactors do not hide a new caller.

### Context-runner adoption result

Within the scanned production TypeScript/TSX files, `createDatabaseContextTransactionRunner` is defined and exported by `src/db/transaction.ts`, but no application caller constructs or uses it. The legacy `withDatabaseTransaction` remains the live default. The signed context therefore remains a tested primitive, not an enforced application boundary. No automatic conversion or blanket wrapper was applied.

### Required next classification before code migration

1. **Subject discovery and bootstrap:** auth membership discovery, tenant listing, and first-tenant creation need subject-only/bootstrap capabilities with narrowly scoped SQL access. Bootstrap must not become a tenant-wide bypass.
2. **Authenticated tenant/workspace operations:** route, tool, orchestration, project-memory, and snapshot paths need context derived from verified server-side identity, with active membership and workspace authorization rechecked in the protected transaction.
3. **Background services:** Sprites termination reconciliation, Sprites exec lease/output handling, and other maintenance paths need distinct service capabilities. A user subject, task lease label, or caller-supplied worker ID is not proof of service identity.
4. **Global/administrative work:** migration execution and schema metadata remain migration-only. Advisory locks and operational maintenance need narrowly defined roles and must not gain ordinary tenant-row access.
5. **Tests and wiring:** every constructor injection, factory default, API route, workflow, and scheduled/maintenance entry point must be accounted for. Context must be transaction-local and fail closed when absent; connection-pool reuse must not leak one caller's context into another transaction.

This scan narrows the callsite inventory but does not complete it. In particular, non-TypeScript sources, dynamically selected modules, external workflow registrations, and actual deployed runtime wiring still require reconciliation. No Neon Preview or Production roles, schemas, policies, credentials, migrations, or application data were changed during this inventory. RLS remains blocked pending complete classification and proof under the actual restricted runtime identity.


## Membership-verified workspace transaction primitive (2026-12-24, exact head `f2ecc2a2ab38e4ddd7cbe2ee82f9e1bdea795b9e`)

A narrow application-side propagation primitive has now been added:

- `src/db/workspace-transaction.ts` starts a transaction with a signed `subject` context, resolves the requested workspace and active tenant membership through `findWorkspaceAccess` on that same transaction, and only then replaces the context with a signed `tenant` context before invoking protected work.
- The lookup takes share locks on the workspace, membership, and tenant rows. Missing, quarantined, or archived membership/workspace access is rejected before promotion. The helper deliberately does not make role authorization decisions; callers must still enforce the role required by the domain operation.
- `src/db/workspace-transaction.test.ts` verifies the ordering, same-client propagation, rejection before promotion when access is missing/inactive, and the distinction between membership validity and role authorization.
- Platform CI on this exact head runs the disposable PostgreSQL forced-RLS proof. That proof covers role separation, key isolation, transaction-local signed context, tenant-only row visibility, tamper/wrong-audience/expiry/malformed-context rejection, key rotation and retirement, and live membership revocation.

**Adoption status: not wired into application callsites.** The workspace runner is currently a tested helper, not an enforced application boundary. Its unit tests inject a mocked transaction runner and mocked context installer; they verify control-flow ordering, not the complete Node-to-PostgreSQL context path. The SQL proof independently validates the database verifier pattern, but uses isolated test-only schemas, roles, and keys. Neither test establishes that Neon Preview can host the equivalent verifier/key-owner split.

The next safe implementation step is to select one authenticated workspace operation whose verified subject is available at the server boundary and whose existing same-transaction membership/role checks can be preserved. Convert only that callsite, add an integration test that exercises the real transaction runner against disposable PostgreSQL, and verify its failure behavior before expanding adoption. Do not enable RLS, change Neon roles, or migrate Preview as part of this step.


## Latest application propagation checkpoint (2026-12-24, application-code head `6be12e672f21e4b455db87220d7ca2b89bc0b4a2`)

The membership-verified workspace transaction primitive has now been adopted by two read-only orchestration endpoints:

- `GET /api/workspaces/[workspaceId]/orchestrations/[orchestrationId]/activity`
- `GET /api/workspaces/[workspaceId]/orchestrations`

Both endpoints now resolve the verified subject's active tenant membership and workspace access in the same signed transaction before reading tenant-scoped orchestration/task data. The selected tenant comes from the verified membership result, not directly from the request. The routes retain their existing role/read-access behavior and bounded response behavior. Access failures are mapped to not-found responses where appropriate; tenant-selection errors retain their established response mapping.

Verification on the exact application-code head:

- Platform CI run [51698534959](https://github.com/lebowskism-beep/engineering-director/actions/runs/51698534959) passed.
- Android CI run [51698535046](https://github.com/lebowskism-beep/engineering-director/actions/runs/51698535046) passed.
- Platform CI includes the PostgreSQL-backed workspace transaction integration test. It uses a real PostgreSQL transaction and the actual membership/workspace lookup functions to verify successful context promotion and denial before protected work for a non-member subject.
- Route tests verify the signed workspace transaction boundary and preserve tenant-selection error behavior.

This is a measured adoption step, not completion of the inventory. The remaining workspace deletion route is not a drop-in candidate because it intentionally preserves idempotent behavior for already-archived workspaces, while the current helper requires an active workspace. Workspace collection listing is tenant-scoped rather than workspace-scoped and needs a separately designed tenant-level transaction primitive. Neither was forced through the workspace helper.

The signed context is still not a complete application authorization boundary. Most legacy transaction consumers, subject/bootstrap paths, injected service/worker paths, and storage metadata paths remain to be classified and migrated. No Preview or Production RLS policies were enabled; no Preview migrations or role changes were made. The inspected Preview role/key-owner boundary remains a hard blocker. The README's current status section records the exact Preview findings and operational prohibition.

## Screenshot-analysis workspace authorization adoption (2026-12-24, source commit `5be6be68afce24cd0ca4a7200edecbba4d56c8af`)

`POST /api/vision/analyze` no longer performs its own legacy transaction and hand-written membership/workspace query. It now calls `withAuthenticatedWorkspaceTransaction` with the authenticated provider subject and the selected tenant/workspace identifiers. The helper validates active membership and workspace access in the same signed transaction, then promotes the context. The callback returns immediately; image decoding, advisory locking, and model inference remain outside that transaction so a database transaction is not held open during network/model work.

Failure mapping preserves the endpoint's previous authorization behavior: missing/inactive workspace access and missing selected-tenant membership return 403; invalid tenant selection returns 400; unexpected database/context failures return 503. The route test now verifies the signed-helper invocation, unauthenticated denial before database access, and both workspace and tenant-membership denial before model invocation.

This is a source-level adoption record only. The latest change is commit `5be6be68afce24cd0ca4a7200edecbba4d56c8af`; no CI run for that commit was visible at the time of this checkpoint. The previously passing Platform/Android runs on `6be12e6` do not verify this follow-up. No Preview/Production database changes, RLS activation, deployments, or paid model calls were made.

## Exact application-code verification checkpoint (2026-12-25, source head `83f4177a73d55ff145439f458da620d4c4a094bc`)

Both required CI workflows completed successfully on the exact application-code head:

- Platform CI [run 51700579788](https://github.com/lebowskism-beep/engineering-director/actions/runs/51700579788): success.
- Android native client CI [run 51700579803](https://github.com/lebowskism-beep/engineering-director/actions/runs/51700579803): success. The full job completed, including universal and arm64-only debug APK builds, compiled-manifest permission checks, embedded JavaScript/Preview OAuth configuration checks, ABI validation, and both artifact uploads.

The latest source adoption is `POST /api/vision/analyze`, which now uses `withAuthenticatedWorkspaceTransaction`. It verifies the authenticated provider subject's active tenant membership and workspace access in the same signed transaction before image processing and inference. The transaction closes before image processing, advisory locking, and model inference. The two read-only orchestration endpoints were migrated earlier. This is incremental call-site adoption, not completion of the transaction inventory or an active RLS authorization boundary.

Both Android artifacts from run 51700579803 were downloaded and independently inspected:

- Universal artifact ID `17815447204`: archive SHA-256 `199f080f870af46a94fd0bd177124082a60a0b27cf2b2589b6e15c550128c6b6`; APK SHA-256 `a0ffdbfbc5f8d1ed8b332f9f86cc10828ab3f9c581cf06d9aa482d7299bd0969`. The APK contains arm64-v8a, armeabi-v7a, x86, and x86_64 libraries.
- arm64 artifact ID `17815800559`: archive SHA-256 `48bf9656e951aeb279ce82e9f9d0d8872e20930166409f60f90a949c79ddd2f8`; APK SHA-256 `e52e087ffbc1997bf4b68cd5101d348b784a05337d1bffea76c427d86f8720ce`. The APK contains arm64-v8a libraries only.
- Both outer archives and nested APK ZIP structures passed integrity checks. Both APKs contain the Android manifest, 21 DEX files, app config, and a non-empty embedded JavaScript bundle. CI passed the compiled-manifest checks for absence of CAMERA and RECORD_AUDIO and the configured Preview OAuth values.
- These are debuggable OAuth-only test APKs. The application API base URL remains unset, so they do not verify Android tenant/workspace APIs, Eve operations, or storage. They are not release-signed or physical-device-validated artifacts. Both GitHub artifacts expire 2027-01-08.

### Historical Preview blocker at the 2026-12-25 candidate checkpoint

The read-only Preview inspection recorded for this candidate shows 29 application tables, migrations 0001–0011 applied and 0012–0013 unapplied, and all 29 tables owned by the `engineering_director` login. That role has `BYPASSRLS`, `CREATEROLE`, `CREATEDB`, and `neon_superuser` membership. RLS and FORCE RLS remain disabled. Separate restricted runtime, migration-owner, verifier-owner, and key-owner identities have not been established, and Vercel Preview lacks `DATABASE_CONTEXT_ACTIVE_KEY_ID` and `DATABASE_CONTEXT_SIGNING_KEYS`. No secret values were decrypted.

Do not enable RLS, apply migrations, change roles, configure the runtime against the candidate signed-context boundary, or deploy until the Neon-specific verifier/key-owner trust split and restricted-role behavior are proven. Disposable PostgreSQL CI does not establish those Preview guarantees.

The PR head was `83f4177` when these application-code checks completed. A subsequent documentation-only README update does not change application code and has not been represented as a new CI pass. PR #31 remains open, draft, and unmerged. No Preview/Production database changes, deployment, credential changes, or paid provider calls were made.

## Sprites command workspace-context adoption (2026-12-25, unverified follow-up)

The optional `agent/tools/run_command.ts` path now calls `withAuthenticatedWorkspaceTransaction` before opening the Sprites sandbox:

- Tenant, workspace, and provider-subject identifiers are derived only from Eve's verified workspace caller context.
- The helper resolves the active tenant membership and workspace access inside one signed transaction, then returns the verified workspace role.
- Viewer-role callers are rejected before `ctx.getSandbox` or `runDurable`.
- Missing/inactive workspace access is mapped to the existing write-access denial. Other membership/context verification failures propagate and also prevent provider access.
- The opt-in Sprites provider gate, per-invocation human approval, deny-all network policy, workspace confinement, durable call identity, and bounded output behavior are unchanged.
- Regression tests were updated to assert the signed-helper scope and to verify that viewer, workspace-access, and tenant-membership failures do not reach the sandbox.

Implementation commit: `d1d9f5a79d27f49b2e3610e82c449685a076ee23`. Test commit: `09545e40b65877cf147a66186e737081da5b89f2`.

**Verification status: passed on the exact PR head.** Platform CI [run 51702220728](https://github.com/lebowskism-beep/engineering-director/actions/runs/51702220728) and Android native client CI [run 51702220647](https://github.com/lebowskism-beep/engineering-director/actions/runs/51702220647) both completed successfully on `be890e2298f179b1b4b50e20acaf989d77f32a70`, which includes the implementation and regression-test commits above. Both workflows reported successful completion with no failed steps. This verifies the repository's automated checks at that head; it does not constitute a live Sprites execution test or prove Neon Preview's verifier/key-owner boundary. No Preview or Production database, role, RLS, credential, deployment, or provider operation was performed.

## Bounded API request-body hardening (2026-12-25, exact head `3c50dc76dac01ee5a6ab4b9747d447372cef7020`)

Added `src/security/read-bounded-request-text.ts` as a shared streaming request-body reader. It enforces a byte limit while consuming the stream, cancels the reader as soon as the limit is exceeded, validates UTF-8 strictly, and does not rely on the untrusted `Content-Length` header. The helper rejects invalid limits and preserves a distinct `RequestBodyTooLargeError` for route-level 413 handling.

The helper is integrated into:
- `POST /api/live/session`, with a bounded allowance for the WebRTC offer and saved transcript.
- `PUT /api/preferences/model`, with a 2 KiB request limit.
- `POST /api/tenants`, with a 2 KiB request limit.
- `POST /api/workspaces`, with a 4 KiB request limit.

Regression tests cover exact-limit acceptance, immediate cancellation on overflow, UTF-8 byte rather than character counting, invalid UTF-8 rejection, empty bodies, and invalid limits. Route tests cover oversized streamed requests and the corresponding response behavior. This is input-resource hardening; it does not replace authentication, tenant membership checks, request-origin protections, or database authorization.

Exact-head verification:
- Platform CI [run 51703587268](https://github.com/lebowskism-beep/engineering-director/actions/runs/51703587268): success, including typecheck, unit tests, disposable PostgreSQL checks, builds, smoke tests, and durable workflow recovery.
- Android CI [run 51703587282](https://github.com/lebowskism-beep/engineering-director/actions/runs/51703587282): success, including universal and arm64 APK builds, merged-manifest permission checks, Preview configuration checks, and artifact uploads.
- Both APKs were downloaded and independently checked for archive integrity, manifest presence, 21 DEX files, embedded JavaScript bundle, and expected ABI contents. They remain debug artifacts and are not physical-device or release-signing evidence.

The Neon Preview verifier/key-owner and restricted-runtime blocker documented above is unchanged. No Preview or Production database, role, RLS, credential, deployment, or provider operation was performed. PR #31 remains open, draft, and unmerged.

## Signed tenant/workspace RLS candidate (2026-12-25, PR #35, source head `9acfade7301224f68ba686b01535db9d846f1896`)

PR #35 adds migration `0014_signed_tenant_rls_boundary.sql` and the corresponding runtime transaction changes. This is a candidate implementation only. It has **not** been applied to Neon Preview or Production.

The migration:
- Creates separate non-login owner roles for application tables, the signed-context verifier, signing-key storage, and existing SECURITY DEFINER trigger functions.
- Creates `ed_runtime_login` and `ed_worker_login` without passwords. The former inherits only the restricted `ed_runtime` role. The latter inherits only `ed_worker_runtime`.
- Enables and forces RLS on the complete 30-table application schema, after checking the expected table inventory.
- Verifies short-lived HMAC-signed subject, bootstrap, and tenant contexts in PostgreSQL. The verifier reads key material from `app_keys.context_signing_keys`; the runtime database role has no schema or table access to that key store. The application process still requires the matching signing key in its configured environment to create signed contexts.
- Transfers all application SECURITY DEFINER trigger functions to `ed_function_owner` and pins their search paths. Verifier functions are owned by `ed_context_verifier` and also use pinned search paths.
- Separates tenant-level workspace-directory visibility from workspace-scoped child-data access.
- Preserves workspace archival semantics. Ordinary contexts cannot read quarantined child data. A signed archive-purpose context may read quarantined child data to check for outstanding work, but its RLS policies deny writes to those child records. It may update the workspace status; once archived, child data is no longer visible.
- Gives the Sprites termination worker a separate database login with only SELECT and UPDATE privileges on `app.sprites_exec_termination_outbox`. It does not receive tenant-table, workspace, process-registry, owner-role, verifier, or signing-key access.

The application uses `DATABASE_URL` with `ed_runtime_login` and `DATABASE_WORKER_URL` with `ed_worker_login`. Both credentials must be provisioned out of band. The migration intentionally sets no passwords, does not configure Vercel, and does not seed signing keys. The matching context-signing key must be provisioned separately in the verifier key table and application signing configuration.

**Disposable PostgreSQL verification passed** on the exact source head:
- Migration 0014 applied after migrations 0001–0013.
- Forced-RLS tenant isolation, tenant-only directory access, workspace-scoped child access, bootstrap and workspace-creation paths, quarantined-workspace denial, read-only archive-purpose access, and archived-workspace child-data denial.
- Runtime and worker privilege separation, including inability to read the signing-key table.
- Existing signed-context proof, concurrent quota reservation tests, typecheck, unit tests, builds, self-hosted OAuth and application smoke tests, durable Postgres Workflow evaluation, and process-restart recovery.

Platform CI [run 51713090917](https://github.com/lebowskism-beep/engineering-director/actions/runs/51713090917) completed successfully on the exact source head above. PR #35 changes no Android files; Android native CI [run 51706129418](https://github.com/lebowskism-beep/engineering-director/actions/runs/51706129418) passed on PR #31's Android source head, which is unchanged in PR #35.

### Remaining Neon Preview gate

Disposable PostgreSQL success does not prove the Neon-specific role and key boundary. The existing Preview blocker remains unchanged: the current `engineering_director` login and its `neon_superuser` membership must not be used as the application runtime; separate restricted roles, actual Neon ownership and privilege behavior, key provisioning, and runtime configuration still require independent verification. Preview was previously at migration 0011, so migrations 0012 and 0013 must precede 0014.

Do not apply these migrations, change Neon roles, seed keys, set Preview environment variables, enable the worker, or deploy until the Neon-specific boundary has been verified and the user explicitly authorizes the rollout. No Preview or Production database, role, RLS, credential, deployment, or provider operation was performed for PR #35. PR #31 remains open, draft, and unmerged; PR #35 is also open and draft, stacked on PR #31.


## Exact Neon Preview catalog verification (2026-12-25, read-only)

A follow-up read-only inspection was executed against Neon project `still-sun-84911556`, branch `br-soft-lab-bo3vkdfp` (`preview/feat/android-native-client-final`), database `neondb`. The catalog query completed at `2026-12-25T06:09:53.226Z`, using the existing `engineering_director` database connection. No application rows or secret values were queried.

Observed results:

- Migration ledger contains exactly `0001` through `0011`. Migrations `0012_durable_task_activity_events` and `0013_unverified_worker_actor_attribution` are absent. The repository candidate contains both migrations before `0014_signed_tenant_rls_boundary`; they must be applied in that order if a future rollout is approved.
- The `app` schema contains 29 ordinary/partitioned application tables. All 29 are owned by `engineering_director`.
- RLS is disabled on all 29 tables; FORCE RLS is disabled on all 29. The `app` schema has zero policies in `pg_policies`.
- `engineering_director` is a LOGIN role with `CREATEDB`, `CREATEROLE`, and `BYPASSRLS` set. The role is a member of `neon_superuser`; that role also has `BYPASSRLS`. The inspection did not find any of the candidate roles `ed_runtime`, `ed_runtime_login`, `ed_worker_runtime`, `ed_worker_login`, `ed_table_owner`, `ed_context_verifier`, `ed_context_key_owner`, or `ed_function_owner`.
- `app_keys.context_signing_keys` does not exist.
- Three application SECURITY DEFINER functions exist: `prune_expired_sprites_exec_output_chunks`, `release_sprites_exec_output_bytes`, and `reserve_sprites_exec_output_bytes`. All are owned by `engineering_director` and have `search_path=app, pg_temp`, not the candidate's restricted owner and pinned search path.
- The database connection reported `current_user=engineering_director` and PostgreSQL `17.12`.

This independently reconfirms the Preview blocker. It is stronger evidence than a migration-ledger-only check: the actual role attributes, role membership, table ownership, RLS flags, policies, key-table absence, and SECURITY DEFINER metadata all fail the candidate's required boundary. Do not apply 0012, 0013, or 0014, create roles, transfer ownership, enable RLS, seed keys, or change application credentials based on this inspection. The current Preview remains unchanged.

The next permitted work is isolated compatibility testing and planning. Any Preview DDL, role/ownership change, key provisioning, environment change, migration, or deployment still requires explicit user authorization. This inspection does not establish Production state.


## Neon migration ownership compatibility review (2026-12-25, static review plus read-only catalog check)

A focused review of `db/migrations/0014_signed_tenant_rls_boundary.sql` identified missing PostgreSQL ownership-transfer prerequisites. This is a source review, not an execution test.

### Confirmed source-level blockers

1. The migration transfers five existing `app` SECURITY DEFINER functions to `ed_function_owner` before transferring ownership of the `app` schema. PostgreSQL requires the target function owner to have `CREATE` on the containing schema when ownership changes. The migration does not grant `CREATE` on `app` to `ed_function_owner`.
2. The later table-owner loop transfers all 30 application tables to `ed_table_owner`. PostgreSQL requires the target table owner to have `CREATE` on the table's schema. The migration does not grant `CREATE` on `app` to `ed_table_owner`.
3. The later `ALTER SCHEMA app OWNER TO ed_table_owner` requires the new schema owner to have `CREATE` on the database, in addition to the migration identity being able to assume the target role. The migration creates `ed_table_owner` with `NOCREATEDB` and does not grant it database-level `CREATE`.
4. The `ALTER SCHEMA app_private OWNER` and `ALTER SCHEMA app_keys OWNER` statements have the same database-level owner prerequisite if those schemas already exist under another owner. The `CREATE SCHEMA IF NOT EXISTS ... AUTHORIZATION` clauses do not change the owner of a pre-existing schema.

The relevant PostgreSQL 17 requirements are documented in the official `ALTER TABLE` and `ALTER SCHEMA` references:
- https://www.postgresql.org/docs/17/sql-altertable.html
- https://www.postgresql.org/docs/17/sql-alterschema.html

The first missing prerequisite is encountered at the `ALTER FUNCTION app.* OWNER TO ed_function_owner` statements, before the application table ownership loop. Therefore, the previous disposable PostgreSQL success report must not be interpreted as proof that this exact migration succeeds under the same restricted ownership privileges unless its test harness grants equivalent privileges or uses a superuser-like migration identity. The migration needs a targeted correction and an explicit test that runs as the intended migration identity, not a PostgreSQL superuser.

### Read-only Neon Preview privilege context

A read-only query against the existing Preview branch reported:
- Database owner: `engineering_director`.
- Current user: `engineering_director`.
- PostgreSQL: `17.12`.
- Current user is a member of `neon_superuser`.
- Current user has database `CREATE` privilege.
- The `app` schema is owned by `engineering_director` and the migration identity has `CREATE` on it.
- `pgcrypto` is not installed in this database.

Neon's compatibility documentation states that SQL-created roles are not automatically members of `neon_superuser`; they receive ordinary PostgreSQL role privileges and must be granted only the privileges they require:
- https://neon.com/docs/reference/compatibility

This confirms the current migration identity's database privilege context, but does not prove that the restricted target roles can be granted temporary database/schema privileges and then have those privileges safely revoked. That sequence must be tested on an isolated Neon environment.

### Required correction and test criteria

Before any Neon rollout is considered:
- Grant the minimum temporary `CREATE` privilege on `app` to each target role that receives ownership of an object in that schema (`ed_function_owner` and `ed_table_owner`) before the corresponding `ALTER ... OWNER` statements.
- Provide the required temporary database-level `CREATE` privilege for schema-owner transfers, including pre-existing `app_private` and `app_keys` schemas. Revoke temporary database-level privileges immediately after the ownership transfers and assert that the restricted roles do not retain database `CREATE`.
- Avoid granting any target owner role membership in another owner role or any administrative role.
- Add migration assertions for final schema owners, object owners, and effective database/schema privileges.
- Execute the full migration on a disposable Neon branch using the intended migration identity and PostgreSQL 17. Verify both a clean install and a case where `app_private`/`app_keys` already exist under a different owner. Test the runtime and worker identities after the migration.
- Keep Preview and Production unchanged until this proof passes and the user explicitly authorizes any rollout.

No migration, role, schema, extension, policy, credential, environment, deployment, or application-data change was made during this review.


### CI privilege level explains why the ownership defect escaped

The PR's `.github/workflows/ci.yml` starts the disposable PostgreSQL 17 service with `POSTGRES_USER=postgres`, then applies migrations 0001–0014 using that same `TEST_DATABASE_URL`. The standard PostgreSQL `postgres` role is a superuser in this service. PostgreSQL superusers bypass the ordinary target-owner `CREATE` privilege checks described above.

Consequently, the successful migration run in Platform CI proves that the SQL executes in a superuser-owned disposable database and that the later RLS tests pass under the test setup. It does **not** prove that migration 0014 can transfer ownership when executed by the intended non-superuser Neon migration identity. The current CI test also does not reproduce the Neon managed-role privilege model.

A required CI improvement is a second migration execution path using a non-superuser migration role with explicitly provisioned, production-equivalent privileges. It must fail if the migration relies on superuser bypass, and it must assert that temporary database/schema CREATE grants are absent from the restricted owner/runtime roles after completion. Keep the existing superuser-based schema bootstrap only where earlier migrations require it; do not label that run as the restricted-identity compatibility proof.


## Follow-up: restricted migration ownership prerequisites verified in CI (2026-12-25)

The source-level ownership-transfer blockers recorded above were corrected in migration 0014. The migration now grants temporary database-level and `app`-schema `CREATE` privileges to the relevant target owner roles before ownership transfers, revokes those temporary grants after the transfers, and asserts the final ownership and absence of retained database `CREATE` privileges.

The new `scripts/test-restricted-tenant-migration.sh` runs the migration as an actual non-superuser `CREATEROLE` migration login in disposable PostgreSQL. It exercises both:
- A fresh schema path.
- A pre-existing `app_private` / `app_keys` schema path where those schemas are owned by another role.

The test verifies the migration session's identity and restricted attributes, applies the migrations without superuser bypass, and checks the resulting ownership and privilege boundary. CI runs this restricted-identity test before the ordinary superuser-based migration/bootstrap path.

**Exact candidate verification:** Platform CI [run 51739768516](https://github.com/lebowskism-beep/engineering-director/actions/runs/51739768516) passed on exact PR #35 head `1f09c877bb2105975771b50b1995dfeedf95b0a9`. All steps passed, including the restricted non-superuser migration test, migrations 0001–0014, signed-context and forced-RLS integration proof, typecheck, unit tests, application builds, self-hosted smoke tests, durable Postgres workflow evaluation, and process-restart recovery.

The previous ownership-transfer blockers are therefore resolved for the tested disposable PostgreSQL 17 scenarios. This is **not** proof of Neon-managed-role compatibility: the test does not reproduce Neon-specific role inheritance, managed privileges, extension availability, or platform restrictions. The exact Preview catalog findings above remain the operative live-environment evidence. Preview and Production remain unchanged; no role, DDL, migration, key, credential, environment, or deployment operation is authorized by this CI result.

### Application transaction propagation review

A source review of the relevant API and agent call paths found the formerly unscoped workspace-operation transactions and corrected them to use `withAuthenticatedWorkspaceTransaction`. Operation claim, lease renewal, completion, failure, workspace revision reads, and snapshot locking now establish the signed subject/tenant/workspace context. The snapshot lock reuses the wrapper's same-transaction verified membership result.

The focused tests assert that the signed workspace scope is passed to the transaction boundary. The exact-head CI run above passed the unit tests and typecheck. Other reviewed protected paths use the tenant-, workspace-, or worker-scoped transaction runners; bootstrap and subject-owned paths use their explicit signed context types.

This work retains the database execution boundary and existing application membership checks. It does not add product-facing user administration or expand the frozen FWRC scope. For this single-operator product, further end-user role or membership features remain out of scope unless a concrete product requirement is approved.


### Neon documentation cross-check (2026-12-25)

A further static comparison against Neon's current documentation narrows the remaining compatibility questions:

- Neon documents that SQL-created roles do not inherit `neon_superuser`. On PostgreSQL 16+, a role creator receives ADMIN on roles it creates but does not automatically receive SET ROLE permission. Neon documents `GRANT target_role TO CURRENT_USER` as the way to enable that role switch; the grant does not replace the new owner's required schema `CREATE` privilege. Migration 0014 now explicitly grants each owner role to the migration identity and separately grants/revokes the temporary database/schema `CREATE` privileges.
- Neon documents `pgcrypto` as a supported extension and provides `CREATE EXTENSION IF NOT EXISTS pgcrypto` as its installation path. Its absence in the inspected Preview catalog is therefore an uninstalled prerequisite, not evidence that Neon lacks support for the extension.
- These documentation matches improve confidence in the candidate's design, but they are not execution evidence. The exact migration still needs to be run on an isolated Neon branch with the intended migration login, followed by catalog assertions for role membership, object/schema ownership, effective grants, extension installation, and restricted runtime/worker behavior.

References:
- Neon role membership and `SET ROLE` behavior: https://neon.com/docs/manage/roles
- Neon PostgreSQL compatibility and SQL-created role privileges: https://neon.com/docs/reference/compatibility
- Neon `pgcrypto` installation: https://neon.com/docs/extensions/pgcrypto

No Neon branch, role, extension, schema, policy, key, credential, or environment was changed during this documentation review.


## Current Neon Preview rollout state (2026-12-25, verified after migration)

**Target:** Neon project `still-sun-84911556`, branch `preview/feat/android-native-client-final` (`br-soft-lab-bo3vkdfp`), database `neondb`, PostgreSQL 17.12.

**Recovery:** Before applying migrations, a recovery branch was created and verified: `recovery/pre-0012-0014-2026-12-25` (`br-morning-violet-bog3wepn`). Its recorded parent LSN was `0/22956C0`. The recovery branch remains retained.

**Applied migrations:** `0012_durable_task_activity_events.sql`, `0013_unverified_worker_actor_attribution.sql`, and `0014_signed_tenant_rls_boundary.sql` were applied sequentially to the authorized Preview branch. The migration ledger now contains 0001–0014.

**Observed post-migration catalog state:**
- 30 application tables; 30/30 have RLS enabled and FORCE RLS.
- 120 policies exist in the application schema.
- All 30 application tables and the `app` schema are owned by `ed_table_owner`.
- All eight expected execution roles exist; `pgcrypto` is installed.
- The runtime login inherits `ed_runtime`; the worker login inherits `ed_worker_runtime`.
- The worker can SELECT/UPDATE only the termination outbox among application tables; it cannot read workspaces, process rows, or signing keys.
- Neither runtime nor worker can read the signing-key table.
- The signing-key table is currently empty.
- The database-side integration proof in `db/tests/0014_signed_tenant_rls_boundary.test.sql` completed successfully against this Preview branch. Its synthetic tenant, workspace, membership, audit, memory, and test-key fixtures were subsequently removed and verified absent.

**CI evidence:** Platform CI [run 51741655199](https://github.com/lebowskism-beep/engineering-director/actions/runs/51741655199) passed on exact PR #35 head `ab4639c1e6274fa752c058f9c7c7f9cd4d2bf773`. The run includes the restricted non-superuser migration test, application migrations 0001–0014, signed tenant context and forced-RLS integration proof, typecheck, unit tests, application/self-hosted builds, durable Postgres workflow evaluation, and process-restart recovery.

### Preview runtime identity and signing-key transition (2026-12-25)

The restricted database identities, signing key, and branch-scoped Vercel Preview variables have now been provisioned under explicit user approval.

**Database identities:**
- The SQL-created login roles initially had no Neon-managed password. Neon rejected its password-reset operation for those passwordless role records. The two login roles were therefore replaced through Neon's role API with password-authenticated roles, then their broad API-created table/schema grants were revoked under `ed_table_owner`. Each login inherits only its intended runtime group.
- `ed_runtime_login`: LOGIN, INHERIT, non-superuser, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS; member of `ed_runtime`; not a member of `neon_superuser`.
- `ed_worker_login`: LOGIN, INHERIT, non-superuser, NOCREATEDB, NOCREATEROLE, NOBYPASSRLS; member of `ed_worker_runtime`; not a member of `neon_superuser`.
- Privilege checks show the runtime identity can access 29 application tables through `ed_runtime` and cannot use `app_keys`. The worker can access exactly one application table: `app.sprites_exec_termination_outbox`, with SELECT/UPDATE only. It cannot read workspaces or signing keys.
- Both login identities were exercised through live Neon role-scoped SQL connections. The runtime identity returned zero workspace rows when no signed identity context was installed.

**Signing key:**
- One 32-byte active key was generated inside the Preview database and inserted into `app_keys.context_signing_keys` as `preview-20261225-a`.
- The matching base64url keyring and active key ID were provisioned to Vercel. The key material is stored as a sensitive environment variable and is not reproduced in this document or chat.
- A database verification probe generated a valid signed subject context and confirmed that the runtime policy helper accepted it. The same payload with an invalid signature was denied. This verifies the stored signing key, HMAC verifier, and runtime policy-helper path agree.

**Vercel Preview configuration:**
- Five variables are configured only for Preview Git branch `feat/preview-tenant-db-boundary`: `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, `DATABASE_WORKER_URL`, `DATABASE_CONTEXT_ACTIVE_KEY_ID`, and `DATABASE_CONTEXT_SIGNING_KEYS`.
- Connection variables and the keyring are marked sensitive. The active key ID is plain metadata.
- The Neon compute has pooling disabled. The connection variables were therefore corrected to use the direct host `ep-dark-night-bopev3ad.c-11.us-east-2.aws.neon.tech`, not Neon's generated `-pooler` host. `DATABASE_URL_UNPOOLED` is direct as required by the advisory-lock validation.
- Vercel metadata was re-read with decryption disabled and confirmed exactly these five branch-scoped Preview records. No environment values were read back.

**Residual Neon administrative membership:** `engineering_director` remains recorded by managed grantor `cloud_admin` as a member of `ed_runtime_login` and `ed_worker_login` with `ADMIN OPTION=true`, `SET OPTION=false`. Neon denied revocation through the available SQL identity. These memberships do not allow `SET ROLE` and do not grant either application login additional privileges. Neither application login is a member of `neon_superuser` or any owner role. Record this as a Neon-managed administrative cleanup limitation, not as runtime access.

**Still pending:** No Vercel deployment was triggered. The environment changes apply to the next Preview deployment of `feat/preview-tenant-db-boundary`; actual application startup, request-level authorization, worker execution, and post-deploy health checks therefore remain unverified. End-to-end Preview tenant isolation must not be marked accepted until that candidate is deployed under separate deployment approval and those live application checks pass. Production remains untouched.

No Production database, Production environment, deployment, PR merge, paid provisioning, or billing change was performed. PR #35 remains open, draft, and unmerged. The recovery branch remains retained.


### Vercel Preview configuration metadata check before runtime transition (2026-12-25, historical)

A read-only Vercel environment inventory was performed for the linked `engineering-director` project with decryption disabled. No environment-variable values were requested or read.

- The inventory returned 69 environment-variable records across Preview, Production, Development, and branch-specific scopes.
- Branch-specific Preview records exist for `feat/android-native-client-final`, including `DATABASE_URL` and `DATABASE_URL_UNPOOLED`.
- No branch-specific records were returned for `feat/preview-tenant-db-boundary`.
- No `DATABASE_WORKER_URL`, `DATABASE_CONTEXT_ACTIVE_KEY_ID`, or `DATABASE_CONTEXT_SIGNING_KEYS` records were present in the inventory.
- A Preview/Production-scoped `DATABASE_URL` record also exists without a branch restriction. Its value and database role were not inspected.

This metadata does not establish which PostgreSQL role any existing `DATABASE_URL` authenticates as, nor which Neon branch it targets. Do not infer restricted runtime identity from the presence of an encrypted variable. The application must remain unaccepted until the Preview `DATABASE_URL` is explicitly wired to `ed_runtime_login`, a separate `DATABASE_WORKER_URL` is wired to `ed_worker_login`, and the signing-key configuration is securely provisioned and verified. These changes remain approval-gated.
