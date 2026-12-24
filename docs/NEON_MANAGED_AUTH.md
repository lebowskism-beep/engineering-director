# Neon Managed Better Auth integration

## Request contract

Browser/API callers send:

- `Authorization: Bearer <Neon Managed Better Auth JWT>`
- `x-engineering-director-tenant: <application tenant UUID>`

The tenant header is a requested scope, not proof of access. The server verifies the bearer token against the server-only `NEON_AUTH_JWKS_URL`, requires a valid `sub` and `exp`, then checks that the user has an active membership in an active application tenant.

The request is accepted only after all three checks succeed:

1. JWT signature and expiry are valid.
2. JWT subject is present and within the supported subject length.
3. `app.tenant_memberships` contains an active membership for the selected tenant and `app.tenants` marks that tenant active.

The Eve principal ID is `<tenant UUID>:<user subject>`. This keeps the same person in different organizations in separate Eve session-member identities. The verified tenant ID, user subject, and membership role are placed in Eve auth attributes. Tool code must read them through `requireTenantCaller(ctx)`, never from model-provided arguments.

## Route policy

`agent/channels/eve.ts` uses this order:

1. Neon Managed Better Auth for customer bearer tokens.
2. Vercel OIDC for trusted service callers.
3. `localDev()` for local development only.
4. `placeholderAuth()` as the final fail-closed fallback.

Eve's built-in session-member guard remains enabled. A user switching tenants receives a different principal identity and cannot reuse a session created under another tenant scope.

## First-tenant bootstrap and tenant selection

On a valid Neon bearer token, the AuthFn resolves the application tenant as follows:

1. If `x-engineering-director-tenant` is present, verify that exact active membership.
2. If no tenant header is present and the user has exactly one active membership, select it.
3. If the user has no active memberships, create a `Personal workspace` tenant and `owner` membership in the same serializable transaction. The stable per-user idempotency key prevents duplicate first-tenant creation on retries.
4. If the user has multiple active memberships, return `409 tenant_selection_required`; the browser must send the selected tenant ID on subsequent Eve requests.

The bootstrap request, tenant, owner membership, and audit event commit atomically. A previously committed but incomplete reservation fails closed for manual reconciliation. A revoked membership is never silently restored. The first personal workspace name is currently a server-side default; tenant renaming and organization creation UI are not yet implemented.

This path depends on the application schema being applied. Until then, the AuthFn fails closed with a service-unavailable response rather than accepting an unscoped caller.

## Browser SDK and Eve bearer-token transport

The browser integration must use Neon's current React SPA SDK rather than implementing the Managed Better Auth protocol manually:

- Install the current Neon JS SDK and initialize `createAuthClient(import.meta.env.VITE_NEON_AUTH_URL)` from `@neon/neon-js/auth`.
- The sign-in/sign-up SDK calls create a session and expose a short-lived JWT as `session.access_token`. The SDK manages the underlying HTTP-only session cookie and refresh behavior.
- Requests to the Eve API must explicitly send `Authorization: Bearer <session.access_token>` and the selected `x-engineering-director-tenant` header. The cookie alone is not the Eve AuthFn contract.
- Retrieve the current session/token through the SDK when preparing an API request; do not persist the JWT in local storage or put it in URLs.
- The selected tenant header remains an untrusted scope selector. The AuthFn verifies active membership before creating the tenant-scoped Eve principal.

References:
- Neon React quick start: https://neon.com/docs/auth/quick-start/react
- Neon authentication flow and `session.access_token`: https://neon.com/docs/auth/authentication-flow

## Revocation and authorization

Neon documents JWT verification against JWKS and identifies the user with the `sub` claim. A valid token can remain usable until it expires, even after sign-out or session revocation. Therefore the application membership check is performed on every route authentication. Protected database tools must repeat the membership check inside the same transaction as the protected operation so a membership change cannot race with the write.

Neon Managed Better Auth session JWTs use the Auth URL's **origin** for both `iss` and `aud`, not the full URL path (for example, `https://<host>`, not `https://<host>/neondb/auth`). The session verifier derives that origin from `NEON_AUTH_BASE_URL` and requires EdDSA, exact issuer/audience, `sub`, and `exp`.

The separate Neon OAuth Provider access-token profile was verified against the isolated Preview branch and its JWKS. The observed access token has protected-header `typ: at+jwt`, EdDSA signature, issuer equal to the full configured Auth base URL (including `/neondb/auth`), an audience array containing the requested resource identifier and the OAuth userinfo endpoint, a `client_id`, `sub`, `scope`, and `exp`. Its issuer and audience are intentionally different from a Managed Auth session JWT.

The server routes `typ: at+jwt` tokens to a separate verifier. It requires the exact OAuth issuer, membership of `NEON_AUTH_OAUTH_RESOURCE` in the audience array, a configured `NEON_AUTH_OAUTH_CLIENT_IDS` allowlist match, EdDSA, `sub`, and `exp`. Session tokens are rejected by the OAuth verifier, and OAuth access tokens are rejected by the session verifier. Scopes are parsed for context but are not yet used as application authorization; active tenant membership remains mandatory for every request.

The current Preview resource `https://api.engineering-director.test` and its public client ID are test-only. Production must use its actual API resource identifier and an explicitly approved client-ID allowlist.

## Current limitations

- The AuthFn and its JWT/tenant behavior have unit tests using a local test key.
- The isolated `apps/oauth-pages` application contains sign-in/sign-up and OAuth consent pages using `@neon/auth/next`. This is the native-app OAuth authorization surface, not the main product's browser sign-in and Eve bearer-token client integration; that main-app integration remains outstanding.
- Real Managed Auth session JWT and OAuth access-token signatures/claims have been verified against the connected Preview JWKS. Real Android secure-storage, refresh-token rotation, logout/revocation, and browser/native callback behavior remain to be tested.
- **Preview schema status (2026-12-24):** migrations 0001 through 0009 are applied and checksum-recorded on Neon project `engineering-director-preview-isolated`, branch `preview/feat/android-native-client-final`. Read-only inspection confirmed the application tables and Neon Auth schema. This is schema verification, not live authenticated route or tenant-isolation acceptance.
- Tenant roles are carried into Eve context, but role-specific tool permissions are not yet enforced.
- Every protected tool/custom route must call `requireTenantCaller(ctx)` and resolve current membership inside its own database transaction. Route authentication alone is not a substitute for per-operation authorization.
