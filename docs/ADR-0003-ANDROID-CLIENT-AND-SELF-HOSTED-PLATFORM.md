# ADR-0003: Android-first native client and Vercel-independent hosting

- Status: Proposed architecture; partial implementation verified in CI
- Date: 2026-12-22
- Owners: Engineering Director
- Supersedes: none

## Context

The product direction is an installable Android application with a real mobile interface, distributed as an APK. The current repository is a Next.js 16 / React 19 web application integrated with Eve, Neon Managed Better Auth, Neon Postgres, and a Vercel Sandbox execution adapter. There is no Android project, Gradle wrapper, or mobile build workflow today.

An APK is a client artifact, not a replacement for server-side services. The application still needs authenticated APIs, durable agent orchestration, model-provider access, tenant/workspace persistence, approvals, and isolated execution. The user has asked to move away from Vercel rather than use Vercel as the host for those services.

## Decision

### 1. Android client

Build the first mobile client with **Expo + React Native + TypeScript**, using native React Native components and navigation. This is an installable native Android application, not a WebView wrapper.

Reasons:
- It creates an Android APK while allowing existing TypeScript product contracts and validation schemas to be reused where practical.
- React Native provides native text input, navigation, scrolling, keyboard handling, accessibility, and secure device storage.
- Neon documents a Managed Better Auth token() method for obtaining a JWT; Better Auth also documents an Expo client integration with secure session storage, but its generic server-plugin requirements may not apply to Neon Managed Better Auth.
- GitHub Actions can build the Android artifact from the repository without requiring a Vercel deployment.

The initial release is Android-first. Do not add iOS scope until requested.

### 2. Authentication and API security

Keep Neon Managed Better Auth as the identity provider unless a verified incompatibility blocks the mobile flow. The current backend authentication code accepts a Neon JWT in the Authorization: Bearer header, not a session cookie. The mobile client must therefore retrieve a short-lived JWT through a supported Neon Auth SDK/API, store refresh/session material only in platform-backed secure storage, and attach the JWT as a Bearer token to application API requests. Never place a long-lived secret or service credential in the APK.

Neon's current documentation describes the Managed Better Auth SDK token() method for obtaining a JWT, and its Data API guide documents the short-lived JWT flow. Verify the exact API and refresh behavior of the pinned @neon/auth 0.9.0 SDK in a React Native runtime before implementation. Do not copy raw token values into logs, analytics, crash reports, or model context.
- Support sign-out, expired sessions, refresh/re-authentication, and OAuth deep-link callbacks.
- Call the existing authenticated application APIs. The server continues to verify the JWT, derive user identity from the verified session, resolve active tenant membership, and enforce workspace authorization.

**Blocking compatibility check:** the generic Better Auth Expo integration requires the server-side `@better-auth/expo` plugin and a matching client plugin. Neon Managed Better Auth owns its server configuration, and the current `@neon/auth` 0.9.0 wrapper supplies a fixed client-plugin list rather than accepting arbitrary plugins. The wrapper's vanilla adapter calls global `fetch` internally and does not expose a supported native secure-cookie storage injection point. The Neon SDK exposes `auth.token()` and extracts the short-lived JWT into the session, but its documented runtime compatibility does not explicitly include React Native. Installing Expo's streaming `expo/fetch` as the native global transport may provide streaming fetch semantics, but it does not prove durable cookie/session persistence or refresh on Android.

The compatibility spike must test two supported-boundary options in order:
1. Test the generic Better Auth Expo client plugin against the managed Neon service for email/password sign-in, JWT retrieval, session restoration, refresh, and sign-out. The Expo plugin stores cookies in configured secure storage, but its normal OAuth callback flow expects a matching server plugin; do not assume that flow works on Neon Managed Better Auth.
2. If the direct client path is incompatible, evaluate Neon's Managed Better Auth OAuth Provider as a **public mobile client using Authorization Code + PKCE**. Neon documents public clients for mobile/desktop apps, no client secret, HTTPS or loopback redirect URIs, and refresh-token grants. This requires a hosted login page, consent page, a trusted HTTPS origin, a registered public client, and a resource identifier. The app should use a verified Android App Link (HTTPS) for release. The Preview-only callback bridge currently uses the `engineeringdirector://oauth/callback` custom scheme for controlled development tests; do not ship that scheme publicly. Configure the App Link only after the release package name and signing certificate fingerprint are fixed. Neon Managed Better Auth session JWTs use the Auth URL's origin for both `iss` and `aud`, not the full `/neondb/auth` path; the backend now enforces that exact origin. OAuth access tokens requested with a resource indicator use the resource identifier as `aud`. Do not solve this by indiscriminately accepting both audiences. Inspect actual OAuth access-token claims, then use a separate verification profile with verified token type and client binding so a session JWT cannot be confused with an API access token. Preserve exact issuer, signature, expiry, subject, and tenant-membership checks.
   
The user has authorized Preview-only Neon OAuth Provider configuration and a public native client. The hosted login and consent pages have a stable HTTPS origin trusted on the isolated Preview branch. The Preview OAuth server is enabled for a controlled token-contract test, with one public PKCE client and the temporary non-resolving resource identifier `https://api.engineering-director.test`; its HTTPS callback bridge is registered. The live contract test passed in CI run `51208537700`. It confirmed that session JWTs use the Neon Auth origin for `iss` and `aud`, while OAuth access tokens use the full `/neondb/auth` URL for `iss`, `typ: at+jwt`, and an `aud` array containing the requested resource and OAuth userinfo endpoint. The OAuth token includes the registered `client_id`. The backend now uses separate EdDSA verification profiles with exact issuer, resource audience, expiry, subject, token-type, and client-allowlist checks; cross-profile rejection is covered. The temporary client and resource are test-only and must not be used in a release. Select the final API resource and register a production client only after explicit production approval. No Production auth settings have been changed. Android-native acquisition, refresh, secure persistence, and device behavior remain unverified. Do not weaken JWT verification or invent a client-trusted identity header.

### 3. Eve client transport for Android

Use `Client` from `eve/client`, not the browser-oriented `useEveAgent` React hook, as the initial native transport. The current Eve client supports a per-request asynchronous Bearer-token resolver, asynchronous tenant/workspace headers, and an injectable `fetch` used for both HTTP requests and event streams. The mobile adapter now lives in `src/mobile/eve-client.ts`; its tests verify fresh token resolution, tenant/workspace header propagation, fail-closed missing-token behavior, HTTPS enforcement, and URL validation. This adapter deliberately accepts the fetch implementation from the caller so the Expo app can pass `fetch` from `expo/fetch`.

Target Expo SDK 58 with React Native 0.88 and React 19.3. SDK 58 documents `expo/fetch` as a WinterCG-compliant streaming Fetch implementation, installs it as the native global fetch by default, and provides Web Streams plus TextDecoder support. The Android app will still explicitly import and inject `expo/fetch` into Eve's client so streaming behavior is visible and testable rather than depending on a global implementation detail. Use `expo-secure-store` ~58.0.4 for secrets/session material; on Android it encrypts values using Android Keystore. The Eve SDK handles NDJSON stream parsing, reconnects, and cursor progression. Persist the session ID, stream cursor, and opaque inbox handle as one versioned session-state record; never construct or edit the opaque handle. Do not report streaming as verified until an Android device test covers interruptions and reconnects.

### 4. Backend hosting without Vercel

Keep the current backend responsibilities server-side:
- Next.js application APIs for tenants, workspaces, model preferences, and app-specific operations.
- Eve's durable agent runtime and callback routes.
- Neon Postgres, Managed Better Auth, and Object Storage as currently configured, subject to separate production-readiness review.
- Model access and routing. The application includes reviewed direct OpenAI/Anthropic SDK adapters and a local Ollama OpenAI-compatible adapter. Routing is fail-closed: `ENGINEERING_DIRECT_MODEL_ROUTING=local` selects the free operator-managed local path; `direct` selects metered provider SDK calls; `gateway` explicitly opts into Vercel AI Gateway. An unset or invalid mode does not silently call a hosted model. Provider keys remain server-only and per-user model allowlisting remains enforced. Vercel AI Gateway remains an optional compatibility path, not the default. The broader Vercel exit still depends on replacing the Vercel Sandbox execution adapter and validating a second isolated execution provider.
- A replaceable isolated execution provider for untrusted repository code. The local session sandbox is the free default in local/self-hosted runtimes; a Vercel runtime fails closed unless a hosted Vercel/Sprites session sandbox is explicitly selected. Hosted Vercel/Sprites session sandboxes and Vercel disposable microVM execution are optional, potentially metered upgrades. Disposable project-code execution stays disabled until a provider is deliberately selected; no free isolated execution provider is currently validated.

**Preferred topology:** one Render Node.js Web Service running the existing Next.js application and its embedded Eve agent through the repository's current `withEve` integration. Eve's official Next.js guide explicitly supports `next start` running the built agent on any Node host. The production build sequence is `eve build`, then `next build`; the service starts with `next start` (the current package script is `pnpm start`). Render documents full Next.js server-side apps as Node web services. This avoids splitting the frontend and Eve runtime into separate services for the first hosted deployment.

**Durable workflow state:** outside Vercel, Eve defaults to a local SQLite world under `.eve/.workflow-data`, which requires persistent local disk and is unsuitable as the default for horizontally scaled or ephemeral hosts. The feature branch now declares and locks `@workflow/world-postgres@5.8.1`, and `agent/agent.ts` selects it through `experimental.workflow.world` only when `WORKFLOW_TARGET_WORLD` is explicitly set to `@workflow/world-postgres`; this preserves the current Vercel/default behavior when that variable is absent. Eve `1.24.0` accepts this package line. CI runs the pinned package's `pnpm exec bootstrap` command against its isolated PostgreSQL service, builds Eve with the Postgres world selected, and starts the self-hosted Next.js/Eve integration with a generated 32-byte test encryption key. The health smoke test passes. CI also runs the ordinary deterministic workflow eval and a forced-restart eval: the latter waits for a persisted start signal, terminates the Eve process group, starts a fresh Eve process against the same PostgreSQL database, and verifies the unfinished workflow completes. Push run #51200491297 and PR run #51200499308 passed on commit `0af0538`. This proves recovery of one deterministic in-flight Workflow run. It does not prove real customer session/approval/stream persistence, callbacks, schedules, graceful shutdown, production ingress protection, or multi-replica behavior.

For this Eve + `eve/next` integration, Eve runs as its own service alongside Next.js; use Eve's root `agent.ts` world selection and the existing `withEve` integration. Do not add the generic Workflow SDK `instrumentation.ts` startup hook unless the application directly owns a Workflow runtime outside Eve. Use a dedicated `WORKFLOW_POSTGRES_URL`; Neon transaction-mode pooling is unsuitable because the World uses `LISTEN`/`NOTIFY`, so use a direct connection or a verified session-mode pooler. The package defaults to 50 workers but a 10-connection pool; its guidance recommends a pool at least worker concurrency + 2. For the initial single-instance service, start conservatively at `WORKFLOW_POSTGRES_WORKER_CONCURRENCY=4` and `WORKFLOW_POSTGRES_MAX_POOL_SIZE=6`, and raise both only after load and database connection limits are measured. Use a distinct `WORKFLOW_POSTGRES_JOB_PREFIX` when multiple applications share a database. CI uses 2 workers and a 4-connection pool. Enable `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` on every runtime process before storing real customer prompts or tool data; the package stores payloads unencrypted unless encryption is configured. For production rollout, choose a future `from` timestamp after every process has loaded the same key list. The Postgres world uses Graphile Worker and supports multiple replicas, but schedule ownership, deployment pinning, callback routing, graceful shutdown, retention, and multi-replica recovery must be tested before enabling horizontal scale.

**Workflow queue-route security is a release blocker, separate from Eve channel authentication.** The Postgres World exposes `POST /.well-known/workflow/v1/flow` for queue deliveries; this route has no built-in authentication or request signature. A publicly reachable caller can forge or replay well-formed queue/step invocations. CI now verifies the self-hosted Next.js public origin returns 404 for this path through the tested `withEve` proxy configuration (PR run #51201448476). This does not replace verification at the actual production ingress/proxy. In the initial single-process topology, keep this route unreachable from public ingress and retain the World's default loopback delivery. Do not try to protect it with Next.js framework middleware: the Workflow documentation warns that middleware can consume the internal request body and break execution. If workers must deliver across hosts, put mTLS or a shared-secret check at the network proxy and strip any client-supplied copy of that header at the edge. Eve's Next.js integration forwards `/eve/v1/*` to the agent. For the Postgres world, the public proxy should forward `/eve/` only, plus `/.well-known/workflow/v1/webhook/` only if the app uses `createWebhook()`. Do not expose `/.well-known/workflow/v1/flow`; it is an internal queue-delivery endpoint and Postgres World does not need it on the public path. The webhook route is protected by its URL token, so do not block the entire `/.well-known/workflow/` prefix. Eve's `/eve/v1/callback/:token` and workflow webhook routes also skip the channel `auth` walk but validate active path tokens; channel auth protects the info/session routes, not these callback routes. Keep `WORKFLOW_PUBLIC_MANIFEST` unset outside testing. Before launch, test that the flow route is not externally reachable, valid internal deliveries work, invalid/expired webhook tokens fail, and callbacks continue to work through the public proxy.

Before selecting a production topology, prove:
- `eve build` followed by `next build` produces a working self-hosted Next.js/Eve service and `next start` serves both app APIs and Eve routes. CI verifies Postgres schema bootstrap, the Postgres world selected at Eve build time, encrypted runtime startup, and `/eve/v1/health`. A separate CI recovery eval verifies an unfinished deterministic workflow resumes after forced Eve process restart.
- The Postgres Workflow world persists a real session, approvals, stream events, queued work, and recovery across process restart; callbacks and schedule behavior are verified through the public proxy.
- Neon auth JWT validation, cookies for the web client, mobile Bearer JWTs, CORS/origins, and new host environment variables work on the new public origin.
- HTTP streaming, request timeouts, background work, graceful shutdown, and deployment upgrades preserve active sessions.
- A single instance is sufficient for the first release; multi-instance operation is enabled only after Postgres world and schedule ownership are proven.
- The deployment can be operated within an explicitly approved cost ceiling.

Render remains a candidate for the main product backend, not an approved production deployment. Its free web services spin down after 15 minutes of inactivity and are not a production target for a durable coding agent. A separate free Render Node web service has now been created solely for the Preview OAuth pages, in Ohio, using a Blueprint-generated cookie secret. Its stable onrender.com URL is trusted by the isolated Neon Preview branch, and the OAuth server stores the sign-in and consent page URLs while remaining disabled. The initial incorrect static-server service was suspended after the corrected Next.js service went live. The main product backend, durable Eve runtime, and code-execution provider are not deployed on Render. No paid resource, custom domain, or production environment was created.

### 5. Remove the Vercel execution dependency

There are **two separate sandbox dependencies** that must be addressed:
- `src/sandbox/execution-provider.ts` imports `@vercel/sandbox` directly. `getExecutionProvider()` currently throws unless `VERCEL=1`, so hosted project-code execution will fail on a non-Vercel host until this adapter is replaced.
- `agent/sandbox.ts` selects Eve's `VercelSandbox` when `VERCEL=1`, but selects `JustBashSandbox` otherwise. The JustBash path is a constrained local-development fallback, not an approved production execution-isolation strategy for arbitrary public users.

The `vercelOidc()` authenticator in `agent/channels/eve.ts` is now enabled only when `VERCEL=1`. Web and native application clients send Neon Managed Better Auth Bearer JWTs. Eve's self-hosted `withEve` proxy rewrites the public route to the local Eve service and forwards the original request headers; it does not require a separate service principal. The Vercel output-service route has a platform-level OIDC caller, so retain that legacy path until Vercel routing is retired, then remove it. Do not accept a client-supplied service identity or trust unsigned headers.

The current execution-provider contract has only one enabled implementation: Vercel Sandbox. Moving the app server alone would therefore not complete the Vercel exit.

Evaluate and implement an alternate provider behind the existing ExecutionProvider interface. Daytona is the first candidate already recorded in ADR-0002, but it must pass the full conformance suite before use:
- Dedicated VM/kernel isolation appropriate for untrusted code.
- Provider-enforced deny-all outbound network access.
- No application, model, GitHub, database, or tenant credentials in the guest.
- Resource, disk, process, file, time, output, and transfer bounds.
- Cancellation that terminates the actual guest workload.
- Idempotent cleanup and interruption reconciliation.
- Snapshot integrity, tenant isolation, quota reservation, and spend controls.

Do not leave a hidden Vercel Sandbox dependency in production execution paths. Do not provision Daytona or another paid execution account until security, pricing, quotas, and user approval are complete.

### 6. Replace Vercel AI Gateway

The current model catalog includes OpenAI and Anthropic model IDs routed through Vercel AI Gateway. A Vercel-independent release must not silently retain this as a required runtime service. Evaluate direct provider integrations (for example, the OpenAI and Anthropic AI SDK providers) or a separate provider-neutral gateway. Preserve the reviewed model allowlist, user preference resolution, usage attribution, budget enforcement, rate limits, and server-only credential handling. Verify model availability, streaming, tool-call compatibility, retries, and cost reporting before switching. Do not add provider credentials, activate paid credits, or create a paid gateway account without explicit approval. Also inventory every remaining `@vercel/*` runtime import and environment variable before declaring the Vercel exit complete; the repository still imports `@vercel/sandbox` directly and routes models through Vercel AI Gateway.

### 7. APK build and distribution

Use GitHub Actions to:
- Install the pinned Node/pnpm and Expo dependencies.
- Generate Android native project files reproducibly.
- Run TypeScript checks, unit tests, and mobile-specific tests.
- Build an APK with the Android Gradle toolchain.
- Publish a test APK as a GitHub Actions artifact during development.
- Publish a release APK through a GitHub Release only after release checks and explicit release approval.

Signing:
- Never commit Android signing keystores, passwords, API keys, or service credentials.
- A debug APK may be used for internal installation/testing.
- A production-signed APK requires user-approved signing-key custody and GitHub encrypted secrets. Do not create or rotate signing credentials without approval.

## Proposed client structure

- apps/android/: Expo application, navigation, screens, native components, app configuration, and Android build configuration.
- packages/contracts/: only genuinely shared, platform-neutral API schemas and typed contracts; avoid a premature monorepo-wide refactor.
- Existing app/, agent/, src/, and lib/ remain the server/backend implementation until an independently reviewed extraction is justified.

The mobile experience should initially cover:
1. Sign-in, sign-up, sign-out, and session recovery.
2. Personal workspace and organization selection.
3. Repository/workspace selection.
4. Agent conversation with streaming responses and reconnect/resume.
5. Clear plan, approval, execution, test, and review states.
6. Model selection and account/workspace settings.
7. Safe handling of backgrounding, network loss, retries, and expired sessions.

Do not expose arbitrary shell execution, secrets, database access, Git writes, or deployment controls in the mobile client. The client is a presentation and API-consumption layer; all authorization remains server-side.

## Incremental implementation plan

1. **Compatibility spike:** verify Neon Managed Better Auth mobile cookies/deep links and token refresh on Android; verify Eve's `Client` transport with Expo streaming fetch, session persistence, and reconnect behavior. A reusable authenticated Eve transport adapter and unit tests now exist in `src/mobile/`; CI must pass before proceeding.
2. **Mobile foundation:** create Expo app, pinned toolchain, navigation, design tokens, error/loading/empty states, and CI typecheck/test/build.
3. **Authentication:** implement secure sign-in/session storage/deep links and prove API authorization with a real test account.
4. **Workspace shell:** tenant selection, workspace list/create, repository selection, and account settings.
5. **Agent transport:** connect to Eve using supported client transport; prove streaming, approval interactions, interruption recovery, and session resume.
6. **Execution portability:** complete alternate sandbox provider evaluation and conformance tests; remove Vercel Sandbox from enabled runtime path.
7. **Self-hosted backend:** build and run the current server on a local/container target, validate Render topology, then request approval before creating external resources.
8. **APK pipeline:** reproducible unsigned/debug APK, install and smoke-test on Android, then separately establish production signing and GitHub Release flow.

Each increment requires a recoverable Git checkpoint, independent tests, updated documentation, and a reviewed diff. The existing draft PR #26 remains open and unmerged.

## Acceptance criteria

- A user can install the APK on a supported Android device without a browser wrapper.
- Sign-in is secure, session state survives app restarts, and expired sessions recover safely.
- Tenant/workspace authorization is enforced by the backend for every request.
- A user can create/select a workspace and start/resume an Eve session.
- Agent output streams correctly; approvals are explicit and bound to the exact action; interrupted sessions recover.
- No Vercel hosting or Vercel Sandbox runtime dependency remains in the released path.
- Untrusted code execution passes the approved provider's isolation and deny-network conformance tests.
- GitHub Actions builds the APK reproducibly and release artifacts are traceable to a commit.
- No paid infrastructure, production release, or signing credential is created without explicit approval.

## External references

- Better Auth Expo integration: https://better-auth.com/docs/integrations/expo
- Neon OAuth Provider / public PKCE clients: https://neon.com/docs/auth/guides/plugins/oauth-provider.md
- Neon OAuth client registration: https://neon.com/docs/reference/api/auth/create-neon-auth-o-auth-client
- Neon Auth SDK package: https://github.com/neondatabase/neon-pkgs/tree/main/packages/auth
- Expo SDK 58 streaming fetch: https://docs.expo.dev/versions/v58.0.0/sdk/expo/#expofetch-api
- Expo SDK 58 SecureStore: https://docs.expo.dev/versions/v58.0.0/sdk/securestore/
- Eve Client SDK: https://github.com/vercel/eve/blob/main/docs/guides/client/index.mdx
- Neon Managed Better Auth: https://neon.com/auth
- Eve self-hosting: https://github.com/vercel/eve/blob/main/docs/guides/deployment/self-hosting/index.md
- Eve Workflow worlds: https://github.com/vercel/eve/blob/main/docs/guides/deployment/workflow-worlds.md
- Eve Next.js integration: https://github.com/vercel/eve/blob/main/docs/guides/frontend/nextjs.mdx
- Eve deployment overview: https://github.com/vercel/eve/blob/main/docs/guides/deployment/index.md
- Eve Workflow worlds: https://github.com/vercel/eve/blob/main/docs/guides/deployment/workflow-worlds.md
- Eve channel route guards: https://github.com/vercel/eve/blob/main/docs/channels/eve.mdx
- Workflow Postgres World security: https://www.npmjs.com/package/@workflow/world-postgres
- Eve Next.js production build: https://github.com/vercel/eve/blob/main/docs/guides/frontend/nextjs.mdx
- Render Next.js deployment: https://render.com/docs/deploy-nextjs-app
- Render service deployment: https://render.com/docs/your-first-deploy
- Next.js deployment options: https://nextjs.org/docs/app/getting-started/deploying
- Daytona TypeScript SDK: https://www.daytona.io/docs/en/typescript-sdk/
