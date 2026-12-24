# Tenant Database Isolation Review

**Status:** Architecture review in progress. No RLS policy or role change is approved by this document.

## Verified Preview findings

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

## Required architecture before enabling RLS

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
