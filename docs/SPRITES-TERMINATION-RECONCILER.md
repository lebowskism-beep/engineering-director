# Sprites termination reconciliation operator runbook

## Purpose and safety boundary
## Current Preview configuration (2026-12-25)

The restricted Preview database logins and credentials are provisioned. Vercel Preview branch `feat/preview-tenant-db-boundary` has branch-scoped `DATABASE_URL` for `ed_runtime_login` and `DATABASE_WORKER_URL` for `ed_worker_login`. The worker login is limited to SELECT/UPDATE on the termination outbox.

This does **not** mean the worker is active. No Preview deployment has been triggered, no scheduler has been created or enabled, and no live provider termination or idle-period reconciliation has been demonstrated. Do not enable Sprites for customer workloads without separate approval and completion of the provider, isolation, compliance, and recovery gates.


The Sprites execution adapter persists remote process-termination intents in the database outbox. The API route at `POST /api/internal/sprites-termination-reconcile` is a bounded, operator-triggered worker entry point that drains at most ten due intents per invocation.

This route only attempts to terminate already-identified remote exec sessions. It does not create Sprites, start workspaces, provision resources, enable customer execution, or change billing. Sprites remains opt-in and must not be enabled for customer workloads until the separate isolation, compliance, concurrency, and live-provider gates are satisfied.

The route is disabled unless `ED_SPRITES_TERMINATION_RECONCILER_ENABLED=true`. It also requires a dedicated `ED_SPRITES_TERMINATION_RECONCILER_TOKEN` bearer secret and the existing server-side `SPRITES_API_TOKEN`. Missing or invalid authorization is deliberately indistinguishable from a missing route (404). Responses are non-cacheable and provider/database errors are not returned to callers.

## Operator configuration

Only configure these variables in an environment where an operator has independently approved Sprites API access:

- `ED_SPRITES_TERMINATION_RECONCILER_ENABLED=true`
- `ED_SPRITES_TERMINATION_RECONCILER_TOKEN`: generate a unique random secret with at least 32 characters. Do not reuse the Sprites provider token.
- `SPRITES_API_TOKEN`: the server-side provider token with the minimum permissions needed to inspect/terminate the managed exec sessions.
- `DATABASE_WORKER_URL`: a separate database connection using the dedicated `ed_worker_login` role. That login inherits only `ed_worker_runtime`, which has SELECT and UPDATE on `app.sprites_exec_termination_outbox` and no application-table, owner-role, verifier, or signing-key access.
- `DATABASE_URL`: the normal application's connection, using `ed_runtime_login` after the signed-RLS migration is provisioned. Do not use the migration-owner connection for application traffic.

Do not put any secret in source control, client configuration, URLs, query parameters, logs, or issue comments. Do not enable the route in an environment where Sprites execution itself has not been approved.

## Invocation

Send an authenticated `POST` to:

```text
/api/internal/sprites-termination-reconcile
```

Include:

```http
Authorization: Bearer <ED_SPRITES_TERMINATION_RECONCILER_TOKEN>
```

No request body is required. Each invocation processes at most ten due records. The JSON response reports `attempted`, `resolved`, and `deferred`; deferred work remains in the durable outbox with retry scheduling and lease expiry.

A scheduler may invoke this endpoint periodically only after an operator has deliberately enabled it and configured the dedicated token. The database migration creates the non-login `ed_worker_runtime` privilege group and the separate `ed_worker_login` login. The normal application uses the separate `ed_runtime_login` role. Preview credentials for both logins are provisioned and branch-scoped `DATABASE_URL` / `DATABASE_WORKER_URL` variables are configured, but the application has not been deployed with them. For any other environment, provision credentials out of band and verify role grants before configuring corresponding variables. Never reuse the migration-owner connection for application traffic or use the runtime `DATABASE_URL_UNPOOLED` as a migration credential. This repository change does not create, configure, or activate a scheduler. Do not treat the endpoint's existence as proof that idle-period reconciliation is running.

## Operational checks

- Monitor the outbox's pending/leased/resolved counts and age of the oldest pending record using the existing database observability controls.
- Investigate repeated deferred attempts, expired leases, or growing pending age before increasing invocation frequency or batch size.
- Keep invocations bounded. Do not run overlapping high-frequency loops.
- Rotate the dedicated bearer secret if it is exposed; disable the route immediately by setting the enable flag to anything other than `true`.
- Do not manually delete outbox rows to clear an alert. Preserve the audit trail and retry state.

## Verification limits

Unit tests verify route gating, bearer authorization, bounded batch invocation, non-cacheable responses, and error redaction. They do not verify a live Sprites API token, live provider termination, a running scheduler, production database concurrency, or Sprites compliance. Those remain separate acceptance gates.
