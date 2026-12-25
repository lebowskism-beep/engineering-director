# Known Issues and Release Gates

## Deployment and live verification

- The current integrated application has passed CI, but the latest Vercel Preview does not contain the current UI. The most recent READY deployment is an older commit. A fresh Preview deployment was rejected by Vercel's free API deployment limit: more than 100 deployments in 24 hours. Retry after the 24-hour window or resolve the plan limit.
- Automatic Git deployments are disabled in `vercel.json`. This prevents every repository push from consuming Vercel deployments. GitHub remains the source of truth; Preview deployments must be deliberately requested.
- Preview deployments remain protected by Vercel SSO. A protected Preview browser test has not yet verified real sign-up/sign-in, cookie/JWT transport, tenant switching, workspace creation, Eve session startup/resume, approval prompts, or hosted sandbox execution.
- No feature-code merge or production deployment has occurred. The initial project-creation action produced a production-target deployment from the empty `main` baseline; it is not the Engineering Director application.
- The isolated Neon Preview branch currently has no application schema or migration ledger; migrations 0001-0009 have not been applied there. The provider-owned `neon_auth` schema is present. A private `engineering-workspaces` bucket exists but is empty. The Vercel Preview environment for `feat/android-native-client-final` currently has no variables. Do not infer that historical migration or credential setup applies to this branch.
- Vercel's AI Gateway project budget is $10/month, includes BYOK spend, and has 50/75/100% alerts. Current spend is $0. A live generation test returned HTTP 403 because Vercel requires a payment card on file to activate its free AI Gateway credits. No charge was incurred; no payment card was added.

## Identity, organizations, and application data

- Neon Managed Better Auth sign-up/sign-in, the same-origin auth proxy, EdDSA JWT/JWKS verification, exact issuer/audience checks, tenant-scoped Eve principals, tenant/workspace APIs, repository picker, model preferences, and browser Eve chat/session recovery are implemented.
- Real Neon sign-in, cookie/JWT retrieval, JWKS rotation, membership revocation, and the complete browser-to-Eve flow remain unverified against a live protected Preview.
- First-personal-tenant bootstrap and named organization creation are idempotent and create the owner membership atomically. Users can switch organizations. Invitations, membership administration, role changes, and account settings are not implemented.
- The request-scoped Neon transaction adapter and membership repositories are covered by unit tests and PostgreSQL CI schema/migration checks, but the application has not yet completed live Neon transaction/fault-injection testing.
- The application schema is owned by the `app` schema; Neon Managed Better Auth owns its separate `neon_auth` schema. Do not introduce a second self-hosted Better Auth service.

## Workspace concurrency, replay, and quotas

- A private `engineering-workspaces` bucket exists on the isolated Preview branch and was empty at the latest read-only inspection. The application schema and migration ledger are absent, so the snapshot metadata migration is not applied. No Vercel environment variables are configured for `feat/android-native-client-final`; storage credential wiring to that branch is not verified. The bounded server-only S3 adapter and approval-gated checkpoint saga are implemented in code but have not been deployed or exercised against the live bucket. Restore remains limited to an empty session workspace and lacks a durable pre-restore safety checkpoint or rollback for partial writes. Automated reconciliation, unquarantine, and orphan-object garbage collection remain unimplemented. The Preview branch is not deletion-protected on the Free plan; production storage remains untouched.


- Workspace file writes, GitHub staging, and approval-gated workspace checkpoint creation use durable PostgreSQL operation claims, actor-bound idempotency, lease renewal, and expired-lease quarantine. Checkpoint commit additionally verifies that the original operation still owns the active workspace lease.
- Approved test/install snapshot collection checks the approved durable workspace revision and holds a shared workspace-row lock while collecting the immutable in-memory snapshot. The isolated runner consumes that snapshot after the lock is released. Session-local Eve revision state is only a supplemental stale-state detector.
- The first durable checkpoint workflow is implemented in code: bounded archive creation, source provenance and high-confidence secret checks, private Neon object storage, read-back hash verification, and Postgres metadata commit. It has not yet been deployed or exercised against the live S3 endpoint. The current Preview branch does not have migration `0003_workspace_snapshots` applied; production is unchanged.
- Non-empty checkpoint restore, automated recovery of pending/needs-reconciliation intents, workspace unquarantine, and orphan-object garbage collection are not implemented. The first restore increment only targets an empty session workspace; partial writes can require manual reconciliation. An uncertain external side effect intentionally leaves its durable intent and operation lease unresolved; after lease expiry the workspace is quarantined rather than assuming success.
- Live concurrent PostgreSQL/Neon fault-injection tests have not yet proven overlapping writer exclusion, fencing after lease expiry, interrupted workflow recovery, cancellation, and snapshot consistency in the hosted workflow runtime.
- Durable operation-ledger coverage does not yet span every external side effect. npm bundle acquisition still has a snapshot-commit-to-reference persistence gap; retries can leave orphaned snapshots or repeat external work.
- Dependency bundle artifacts are temporary Vercel Sandbox snapshots, not a durable artifact registry. Durable reconciliation, reference tracking, and garbage collection remain open.
- Workspace aggregate checks are bounded safeguards, not atomic tenant/account budgets. Per-tenant and per-user concurrency, storage, package-download, sandbox-runtime, and spend reservations are not yet enforced transactionally before billable work.
- Disposable test VMs have 64 GB of ephemeral disk; a smaller disk quota is not currently enforced for untrusted tests.

## Execution and repository support

- A provider-neutral execution contract is implemented, but Vercel remains the only enabled provider. Daytona is the leading alternate candidate, not yet approved or provisioned. Its VM isolation and explicit deny-all egress depend on the exact sandbox type and organization tier; these must be proven before any adapter can handle untrusted code. See `docs/ADR-0002-EXECUTION-PROVIDER-PORTABILITY.md`.


- Disposable execution now goes through a provider-neutral contract. Vercel Sandbox is the only implemented adapter; no alternate execution provider has been provisioned or enabled. The contract is an architectural seam, not evidence that workloads have moved off Vercel.


- Dependency acquisition, exact npm CLI provisioning, offline installation, and Node test execution are implemented with explicit human approval, trusted registry acquisition, integrity checks, archive preflight, no lifecycle scripts, and deny-network disposable microVMs.
- The real npm CLI registry archive and complete approval/acquisition/install/test flow have not yet been exercised in a live hosted microVM. Hosted sandbox execution and approval prompts remain release gates.
- Only the fixed Node built-in test command is enabled. Arbitrary shell, general project build commands, user-defined npm scripts, third-party test runners, and lifecycle scripts remain disabled.
- npm lockfile analysis supports npm v2/v3. Workspace file transfer has a 100 KB per-file limit, which excludes many real-world lockfiles and larger source assets.
- Repository inspection is bounded and read-only. It does not yet automatically enumerate branches/commit history or produce a complete architecture inventory.
- Persistent project memory and a durable user-facing task ledger are not implemented.
- Agent tools do not push commits to GitHub, create/merge PRs, or deploy applications. Human review remains required for those actions.

## Verification snapshot

- Latest branch head: `140040dde7d82ca3986c134432c0e024724f9622` (`140040d`) on `feat/product-app`, in open draft PR #26.
- GitHub Actions run #1940 on the latest head completed successfully. Run #1941 also completed successfully on the same commit. The workflow completed PostgreSQL schema/migration checks, migration dry-run safety, TypeScript typecheck, unit tests, Next.js production build, and Eve/Nitro production build.
- The code change correcting the Neon S3 SigV4 canonical-header newline is in commit `b8ddfb9`. CI run #1938 on that code commit passed all 437 tests across 56 files plus both production builds. The latest head adds documentation only.
- The latest Vercel READY deployment is still from older commit `1fbc05c3b640a7ea73287255b2937f53205ef3e7`. It does not contain the current branch head or the SigV4 correction.
- A fresh Preview deployment was rejected with HTTP 402 because the Hobby team exceeded its 100-deployments-per-day quota. The CLI, Git integration, and API all create deployments and do not provide a legitimate quota bypass. No billing or plan change was made.
- Existing Preview unauthenticated smoke checks returned HTTP 200 for the homepage and auth session endpoint, and HTTP 401 for tenant, workspace, and model-preference APIs. These checks were against an older deployment and do not prove current-code behavior.
- Real browser sign-up/sign-in, JWT/cookie transport, tenant switching, workspace creation, Eve session startup/recovery, approval interactions, model invocation, hosted sandbox execution, and live Neon Object Storage upload/download remain unverified.
- The consolidated implementation remains in draft PR #26. No merge, production database migration, or production deployment has occurred. The isolated Preview Neon branch is separate from production; it is persistent but not deletion-protected on the Free plan.

## Android and Vercel-independent platform work

- The Android/Expo project and CI APK workflow are implemented. On current head `9fb9586`, Android CI has passed dependency installation, Expo compatibility, TypeScript, bundle export, and native project generation; Gradle APK compilation is still running. Previous branch revisions produced debug APK artifacts, but no artifact is yet verified for the current head. Physical-device testing and a release-signed package remain outstanding.
- The current application API authentication helper accepts Authorization: Bearer JWT only. A React Native client must obtain and refresh the JWT through a supported Neon Managed Better Auth SDK/API and store session material securely. The mobile token lifecycle has not been tested.
- The generic Better Auth Expo integration's server plugin is not configurable through the Neon-managed SDK. The native app therefore uses the Preview public OAuth Provider with Authorization Code + PKCE; this live token profile is verified, but the actual Android browser callback and token exchange still need physical-device proof.
- A reusable `eve/client` transport adapter exists in `src/mobile/eve-client.ts`; its unit tests cover dynamic Bearer-token resolution and tenant/workspace headers. CI typecheck and unit tests now pass.
- The native app must inject Expo's streaming fetch into `eve/client`; React Native's default fetch does not expose the response stream required by Eve. This has not yet been verified on a physical Android device.
- Native browser OAuth callback handling, Android SecureStore persistence, refresh-token rotation, and sign-out are implemented in the app scaffold but are not yet verified on a physical Android device. The current custom-scheme callback is Preview/development only; a verified Android App Link is required before public release.
- Eve's official `withEve` integration is smoke-tested in CI as a self-hosted Next.js production process (`eve build`, `next build`, `next start`), and `/eve/v1/health` responds successfully. The feature branch pins `@workflow/world-postgres@5.8.1`, conditionally selects it in `agent/agent.ts`, bootstraps its schema in CI, and starts the runtime with an ephemeral encryption key. A separate CI test now also proves that one unfinished deterministic Workflow run resumes after the Eve process is forcibly terminated and restarted against the same Postgres database. This does not prove real session/approval/stream durability, callbacks, schedules, graceful shutdown, or multi-replica behavior. Until `WORKFLOW_TARGET_WORLD=@workflow/world-postgres` is explicitly set, the default local world remains in use outside Vercel.
- Render remains a candidate only. No Render service has been created. Free services spin down after 15 idle minutes and are not a durable-agent production target; paid services require explicit approval.
- Vercel Sandbox remains the only enabled execution provider. Hosting Next.js/Eve elsewhere would not by itself remove the Vercel runtime dependency.
- The Eve agent still selects `VercelSandbox` on Vercel and `JustBashSandbox` otherwise; the local JustBash fallback is not approved as production isolation for public untrusted code. `agent/channels/eve.ts` now enables `vercelOidc()` only when `VERCEL=1`. The self-hosted `withEve` path uses the caller's Neon Bearer JWT and does not depend on Vercel OIDC. The Vercel authenticator is retained only for the legacy Vercel output-service route and must be removed when that route is retired. This does not remove the remaining Vercel Sandbox or AI Gateway dependencies.
- The current model catalog is routed through Vercel AI Gateway. A full Vercel exit also requires replacing this model-routing dependency while preserving provider allowlists, user preferences, streaming/tool behavior, usage budgets, and server-only credentials.
- No alternate execution provider, paid hosting resource, Android signing credential, or release APK has been provisioned or created.

### Postgres Workflow world verification and remaining gates

- Feature branch `feat/android-native-client`, draft PR #29, commit `98ee236`: GitHub Actions push run `51195533712` and PR run `51195543751` passed the pinned Workflow World schema bootstrap, application migrations, TypeScript, unit tests, Eve/Nitro build, Next.js build, encrypted Postgres runtime startup, `/eve/v1/health`, and the offline Postgres Workflow eval.
- The CI encryption key is generated randomly for that run and is not a production credential. No production database or hosting environment has been configured.
- Latest verification on commit `0af0538`: push run #51200491297 and PR run #51200499308 both passed, including the forced process-restart eval. The test-only signal is explicitly passed as workflow input; the test confirms a fresh Eve process starts and the workflow's completion assertions pass against the unchanged Postgres service.
- The CI-only `workflow_probe` executes recorded steps separated by a persisted sleep and completes against Postgres using Eve's deterministic mock model. A second eval now proves an unfinished run resumes after forcibly terminating and restarting Eve. Real customer-session state, approvals, stream events, callbacks, schedules, graceful shutdown, and multi-replica recovery remain open.
- The Postgres World's `POST /.well-known/workflow/v1/flow` endpoint has no built-in authentication. Keep it off public ingress. For Eve's Postgres world, the public proxy should forward `/eve/` and only the token-protected webhook path if the application uses `createWebhook()`; do not forward the internal flow endpoint.
- CI now verifies that the self-hosted Next.js public origin returns HTTP 404 for a POST to `/.well-known/workflow/v1/flow`. Latest PR run #51201448476 passed. This proves the tested `withEve` proxy path does not expose the route; repeat the check at the actual production ingress/proxy before launch.
- A free Render service now hosts only the Preview OAuth Next.js app; the main product backend is not deployed there. The first incorrect static-server service was suspended. No paid hosting, production Neon workflow database, production encryption key, alternate sandbox provider, or Android APK has been provisioned.
- The Neon Preview OAuth provider is enabled only for contract testing. Its public PKCE client uses the temporary, non-resolving resource identifier `https://api.engineering-director.test` and the hosted HTTPS callback bridge. A live CI contract test passed: the Neon session JWT uses the Auth origin as both `iss` and `aud`; the OAuth access token uses the full `/neondb/auth` URL as `iss`, `typ: at+jwt`, EdDSA, the requested resource plus the OAuth userinfo URL as `aud`, and the registered `client_id`. Cross-profile rejection passed. The backend now verifies session and OAuth tokens separately, including issuer, audience, expiry, subject, token type, and client allowlist. The temporary resource and Preview client must not be used in a release; select the final API resource and register a production client only after explicit production approval. Android token acquisition, refresh, and device-level behavior remain unverified.
- The production Next.js OAuth routes and security headers now pass CI run #51205906326 on commit `d0e8196`. The preceding static-file harness failed because the app is a server-rendered Next.js app with a same-origin auth route; that harness was removed and replaced with a production Next.js server test.

- The native Expo app scaffold now exists under `apps/android`. Expo SDK compatibility, TypeScript, and Metro bundling passed lockfile bootstrap run `51212191443`. A generated debug APK and physical-device sign-in test are still pending. No production OAuth client, API resource, backend host, or signing key is configured.

## Native Android Preview status update (2026-12-22)

This section supersedes earlier statements in this file that the Gradle APK build or APK artifact upload were still pending.

- Android debug APK build and artifact upload are now verified. Android CI run #51213048749 passed on commit `4ae5b1453f33a5427ed814cb3c04e453c46eb238`; artifact `engineering-director-android-debug` is 48,884,530 bytes and expires 2027-01-06.
- Main platform CI run #51213048863 passed on the same commit, including PostgreSQL migrations, typecheck, unit tests, production builds, OAuth-page server test, self-hosted Eve health and internal Workflow-route checks, durable Workflow execution, and forced-process-restart recovery.
- The APK has not been installed or exercised on a physical Android device. Real Preview browser authorization, callback handoff, secure persistence on-device, refresh/rotation against Neon, tenant/workspace selection, and live Eve interaction remain release gates.
- The native app now includes a first agent workspace with streamed chat, tool/task activity, cooperative cancellation, transcript restoration, and native approval/question decisions. Physical-device reconnect/resume and end-to-end live Preview behavior remain unverified.
- The custom `engineeringdirector://oauth/callback` scheme is for controlled Preview testing only. Public release requires a verified Android App Link and the actual release certificate fingerprint.
- The OAuth resource and public client are Preview-only test configuration. They must not be reused in a production build. No release signing key, production OAuth client/resource, production API host, or production deployment is configured.
- Vercel exit remains incomplete until both Vercel sandbox paths are replaced: Eve's per-session workspace provider and the separate disposable test/install execution provider. Vercel AI Gateway routing and the legacy Vercel OIDC output-service path must also be retired. Self-hosted Next.js/Eve CI does not complete this migration.

## Native Android agent workspace: implementation and verification status

- A first native conversation workspace is now implemented on the feature branch. It uses Eve's typed Client SDK to create and attach durable sessions, send messages, stream reply events, surface tool/task activity, and request cooperative cancellation.
- The local device stores only the active session ID in Android SecureStore. The authoritative transcript is fetched from the durable Eve session snapshot after restoration.
- Main platform CI run #51256688823 passed, including the interaction lifecycle unit tests and forced-process-restart recovery. Android run #51256688938 passed the complete native build and artifact-upload pipeline.
- Native approval/question controls are implemented. The UI submits approve/deny, structured options, and free-text answers using the original interaction ID; restores pending requests from durable history; keeps sign-in interactions separate; and waits for authoritative settlement.
- No physical-device test or live Preview conversation test has been completed for this increment.


## Native Android interaction controls update (2026-12-23)

- Native approval and question cards are implemented. The app submits decisions through Eve's typed `ClientSession.respond()` API and retains the original interaction ID.
- Open interactions are reconstructed from the durable session snapshot. Submitted answers remain locked across app restoration until Eve emits `interaction.settled`; non-applied response outcomes can be retried.
- Sign-in interactions are deliberately not rendered as approvals. They continue through the web sign-in flow.
- Main platform CI run #51256139771 passed. Android run #51256139828 passed dependency installation, Expo compatibility, TypeScript, Metro export, and native project generation; Gradle APK compilation and artifact upload are still pending.
- No physical-device test or live Preview approval/question interaction has been completed. The debug APK is not a release build.


## Vercel-exit provider research update (2026-12-23)

- Fly Sprites 2 is the leading candidate for a controlled sandbox proof of concept because it documents hardware-isolated persistent microVMs and host-enforced outbound egress policies. It is not provisioned or approved.
- Sprites 2 is currently Virginia-only and is not covered by Fly's SOC 2 report or EU data-processing terms. Its JavaScript SDK also lacks several file read/list/move/delete methods on the v2 API; command execution is the documented workaround. These are evaluation and production-readiness gates.
- Daytona remains a candidate, but current docs restrict per-sandbox `networkBlockAll` customization to Tier 3/4; Tier 3 requires a $500 top-up. No Daytona account or resource has been created.
- The architecture now records two separate sandbox migrations: Eve's long-lived per-session workspace provider and the disposable test/install execution provider. Passing one does not complete the Vercel exit.
- No external sandbox account, token, paid tier, or workload has been created.


## Native Android approval APK verification (2026-12-23)

- The native approval/question revision is now APK-build-verified. Android CI run #51256688938 passed all steps, including Gradle `assembleDebug` and artifact upload.
- Artifact: `engineering-director-android-debug`, 48,884,533 bytes, SHA-256 `9fff9360ebb32fc3e593d328ce9e95ce18086b51d3ad3882ace07016c2ac9f2b`, expires 2027-01-06.
- Main platform CI run #51256688823 also passed, including unit tests for response settlement/retry/restoration and the Postgres workflow process-restart recovery test.
- This is a CI build artifact, not a release-signed APK. It has not yet been installed or tested on a physical Android device; real Preview authentication, live agent streaming, approval/question decisions, and app-restart behavior remain unverified on-device.

## Fly Sprites 2 adapter security gate (2026-12-23)

- Fly publishes `@flydotio/sprites-eve`, but the reviewed prototype applies deny-all only after creating/forking a running Sprite. Its own documentation acknowledges that a process crash in that interval leaves the Sprite unrestricted.
- The prototype also applies network policy only on the create path. A retry that finds an existing Sprite does not re-verify its egress policy.
- Do not adopt this adapter unchanged or treat the current tests as proof of crash-safe network isolation.
- Sprites 2 API supports creating a Sprite with `start: false`. A hardened adapter should create stopped, set and read back the host-enforced deny-all policy, then allow command execution. The current JavaScript SDK does not expose the create-time `start` option, so the adapter needs a bounded raw API call or an upstream SDK fix.
- On every resume, verify the resource's provider identity and deny-all policy before exposing a connection. Cleanup and policy verification must remain idempotent after caller interruption.
- Current SDK file reads/list/move/copy/delete return 409 on Sprites 2; use bounded command execution for file operations. Prefer WebSocket `exec`/ `execFile` over HTTP streaming because the SDK documents ambiguous HTTP frame boundaries.
- No Fly SDK dependency, account, token, Sprite, or customer workload has been added or provisioned. A live proof remains gated on explicit user authorization and must use no customer source or secrets.

## Vercel AI Gateway exit gate (2026-12-23)

- The current root agent's dynamic model selector returns model ID strings, which Eve routes through Vercel AI Gateway.
- Eve 1.24.0 supports direct provider model instances and includes `openai()` / `anthropic()` helpers. The app now has an explicit allowlisted direct-model factory behind `ENGINEERING_DIRECT_MODEL_ROUTING=direct`, with unit tests and explicit context windows. The default remains Gateway until provider credentials and live checks are ready.
- Direct provider credentials are a separate requirement: Eve reads server-side `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`. A Vercel AI Gateway key is not a substitute. No new provider credentials have been provisioned.
- Direct models need explicit verified context-window metadata. Audit compaction, subagents, decision/approval models, `auto()` choices/fallbacks, and delegated model lists because some default decision-model paths can still use AI Gateway.
- Do not mark the Gateway migration complete until every model path is direct or intentionally documented and live provider calls, tool calling, streaming, usage, cancellation, and compaction have passed.

## Fly Sprites 2 control-plane prototype (not enabled)

- A new `agent/sprites/control-plane.ts` module implements stopped creation, deterministic ownership, deny-all policy application/readback, post-start policy verification, and fail-closed stop/delete guards using injected HTTP.
- This is not a complete Eve sandbox provider and is not selected by runtime configuration. No Fly token, account, Sprite, SDK dependency, or customer workload exists.
- The module must pass CI typecheck/unit tests and added concurrency/interruption fault tests before further integration. Real provider validation remains explicitly gated.
- The provider connection layer still needs exec WebSocket stream handling, process-tree cancellation, filesystem operations over supported mechanisms, persistent state across processes, and cleanup/reconciliation.
- Sprites 2 exec WebSocket sessions are reattachable for only 30 seconds after the last socket disconnect. This is a hard recovery constraint for worker restarts and must be tested before claiming durable Eve process recovery. HTTP exec is capped at 10 minutes and can replace invalid UTF-8 unless base64 output mode is used.
- `vercelOidc()` remains only as a conditional legacy Vercel runtime compatibility path. Self-hosted requests already forward the original bearer token to Eve and are authenticated by Neon Managed Auth. Remove the OIDC branch only during final Vercel runtime cutover; no replacement auth scheme is required.


## Sprites Eve provider contract finding (2026-12-23)

- Exact Eve 1.24.0 source confirms that the provider's JSON state is returned by `start()`; later `SandboxConnection.spawn()` calls have no API to update that state. Active Sprites exec session IDs and output offsets therefore need a separate shared durable registry for cross-worker recovery.
- Eve's `ctx.storagePath` is a host directory, not a documented cross-process/deployment store. Do not use it as the authoritative exec-session registry.
- Sprites exec reattachment is limited to 30 seconds after disconnect. Recovery beyond that window must mark the command lost rather than silently rerun it.
- Full lifecycle and transport requirements are documented in `docs/SPRITES-EVE-ADAPTER-CONTRACT.md`. No WebSocket adapter, shared registry, Fly resource, or production provider wiring has been implemented.


## Current Preview infrastructure and verification correction (2026-12-24)

This section supersedes earlier Preview-environment statements above where they conflict. The older verification snapshots describe earlier branch states and must not be used as current infrastructure evidence.

### Isolated Neon Preview

- Project: `still-sun-84911556`.
- Branch: `br-soft-lab-bo3vkdfp` (`preview/feat/android-native-client-final`).
- The `app` schema is present and application migrations `0001` through `0011` are recorded with checksums. This supersedes the earlier statements that the application schema and migration ledger were absent.
- Latest read-only aggregate inspection found 1 tenant, 1 membership, 4 workspaces, 0 agent sessions, and 0 agent tasks. Neon Auth tables are intact.
- The private `engineering-workspaces` bucket exists and was empty at the latest inspection. Object storage is enabled in `us-east-2`.
- Vercel Preview environment variables scoped to `feat/android-native-client-final` include the branch-specific Neon database, Neon Auth, private storage endpoint/credentials, and dedicated storage smoke-test token. Values were inspected without decrypting secrets. This supersedes the earlier statement that this branch had no environment variables.
- No live application API request with an authenticated user has been completed. No live storage upload/read-back/delete smoke test has been completed. Existing route tests and source review are not live acceptance.

### Vercel Preview and quota gate

- The latest known READY Preview deployment is `engineering-director-2khy2j711-kung-fu-drew.vercel.app`, deployment ID `dpl_5j7GfPMDamy7EZ18ik7ACc8c7xDv`, built from commit `a9fa3aa5577065073a54e866ddc8c2021e28c960`. It is 49 commits behind the current branch head at the time of inspection.
- An unauthenticated `GET /api/tenants` against that old deployment returned HTTP 401 with `Cache-Control: private, no-store`. This only verifies the old deployment's unauthenticated guard; it does not verify current source or authenticated behavior.
- The Vercel team is on the Hobby plan. A prior fresh Preview deployment was rejected because the free API deployment limit exceeded 100 deployments in 24 hours. No deployment or alias change has been made during the current release-gate review.
- A user-provided Vercel usage screenshot showed Fast Data Transfer at 29.4 MB of 100 GB, Fast Origin Transfer at 16.11 MB, Private Data Transfer at 0 B, CDN Requests at 3.2K, and ISR Reads at 37. This reduces concern about those network-transfer limits but does not establish remaining build, deployment, function, or all other Hobby quotas.
- The connected tools have not established complete remaining Hobby quota or a demonstrated safe rollback procedure. Do not deploy, change aliases, or consume additional Preview deployments until both are verified.
- `vercel.json` has Git automatic deployments disabled. Keep this setting until a deliberate release process is approved.

### Latest branch and CI state at this correction

- Current branch head: `164c78846fafaf749b6c7299087c92ff308bf6a5`.
- Draft PR #31 remains open and unmerged.
- Platform CI run `51656747070` and Android CI run `51656747085` were still in progress at the latest check. Their results must be checked again; neither is recorded as passed here.
- The preceding platform run `51656223576` was cancelled after a newer commit was pushed. The preceding Android run `51656223574` was still running at the latest check and is not evidence for the current head.
- The latest code change corrects Android restore-timeout UI wording so it does not claim the saved session is accessible when SecureStore's underlying read may have stalled. It does not bypass the serialized SecureStore queue or prove native storage recovery.

### Release evidence still missing

- The physical-device OAuth round trip and automatic session restoration were previously verified on an earlier Android APK. That evidence does not verify the current APK or token refresh, refresh-token rotation, expiry, sign-out, streaming, approvals, or reconnect behavior.
- The current branch requires fresh CI artifacts and a current-build physical-device test.
- Live authenticated tenant/workspace API operations, cross-tenant denial, actual object-storage PUT/GET/HEAD/DELETE, live model routing, and hosted execution remain unverified.
- Preview rollback has not been demonstrated. Production remains untouched. PR #31 must not be merged, and the project must not be called a Fully Working Release Candidate until every critical gate in `docs/FULLY-WORKING-RELEASE-CANDIDATE.md` has recorded passing evidence.

## Current candidate and Preview re-audit (2026-12-25, exact candidate `f435eaa38149f3d70e212d36f981ed6269a4579d`)

This is the newest read-only infrastructure and CI checkpoint. It supersedes earlier statements in this file about the current branch head, deployment age, and CI state. Older sections remain historical records.

### Exact-head CI and Android artifacts

- Platform CI [run 51692651687](https://github.com/lebowskism-beep/engineering-director/actions/runs/51692651687) passed on `f435eaa38149f3d70e212d36f981ed6269a4579d`.
- Android CI [run 51692651704](https://github.com/lebowskism-beep/engineering-director/actions/runs/51692651704) passed on the same exact commit, including both Gradle debug builds, manifest permission checks, embedded bundle/Preview configuration checks, arm64 ABI verification, and artifact uploads.
- Universal debug artifact archive SHA-256: `73328926e442d38152102921bc395fe13c0f706cbb9c518aeca91c77142a6e05`. Contained APK SHA-256: `cfec160652184ee81889e25ab3ae4b1edc77af9cdae60611fb0baaa0c60c1a1a`.
- arm64 debug artifact archive SHA-256: `ed4259e0a7c07d5b8699af0fcdc24e9cb8f55a5e1b6b2a664cd4c0a4fe51b3ed`. Contained APK SHA-256: `03909d8f918818c834b2c8552a6c36c65b2d5b3cb7986f110b48a4c00f7e669b`.
- Both archives and nested APK ZIPs passed integrity checks. Both APKs contain `AndroidManifest.xml`, `assets/app.config`, `assets/index.android.bundle`, and 21 DEX files. Their embedded JS bundle is identical (SHA-256 `153c51ebd67e0896d9334b3b2109f8e5c78f70dc168328e68e3b2f7df497c76a`). The arm64 APK contains only `arm64-v8a` native libraries; the universal APK contains `arm64-v8a`, `armeabi-v7a`, `x86`, and `x86_64`.
- These are debug APKs, not release-signed artifacts. The Android Preview configuration intentionally leaves `EXPO_PUBLIC_API_BASE_URL` unset, so these artifacts exercise hosted Neon OAuth but are not end-to-end app clients. They do not prove tenant/workspace API, Eve session, orchestration, or storage behavior from Android. Physical-device acceptance, token refresh/sign-out on-device, verified Android App Links, and release signing remain open.

### Current isolated Neon Preview branch

Read-only inspection of project `still-sun-84911556`, branch `br-soft-lab-bo3vkdfp` (`preview/feat/android-native-client-final`), database `neondb`, found:

- The `app` schema contains 29 application tables. The migration ledger records `0001` through `0011` only. Current candidate source includes migrations `0012_durable_task_activity_events` and `0013_unverified_worker_actor_attribution`; neither is applied to this Preview branch.
- All 29 application tables are owned by login role `engineering_director`. That role is not superuser, but has `CREATEROLE`, `CREATEDB`, `BYPASSRLS`, inherits `neon_superuser`, and is the only Postgres role listed for the branch.
- RLS and FORCE RLS are disabled on all 29 application tables. The current Preview branch therefore does not have the restricted runtime identity or database-enforced tenant boundary required for release.
- No separate restricted runtime, migration-owner, verifier-owner, or key-owner role is present. The signed-context workspace transaction helper remains unwired into application callsites; the disposable PostgreSQL proof is not evidence that the equivalent Neon role/key boundary is established.
- The branch's single read-write compute is 0.25 CU with autosuspend disabled and was active during this inspection. At the project usage snapshot, configured project quotas were: compute 8,125 / 72,000 seconds; active time 32,112 / 288,000 seconds; data transfer 9,943,528 / 1,073,741,824 bytes; written data 0 / 536,870,912 bytes. These are project-level Neon quota figures only. They do not establish remaining Vercel/Render plan quotas or a safe deployment/rollback window.
- No Preview migrations, role changes, RLS policies, credential changes, storage writes, or application-data changes were performed during this audit.

### Deployment and service alignment

- The latest branch-associated Vercel deployment inspected is READY at `engineering-director-2khy2j711-kung-fu-drew.vercel.app`, deployment `dpl_5j7GfPMDamy7EZ18ik7ACc8c7xDv`, built from `a9fa3aa5577065073a54e866ddc8c2021e28c960`. GitHub comparison shows that commit is 169 commits behind `f435eaa38149f3d70e212d36f981ed6269a4579d`; it is not deployment evidence for the current candidate.
- Branch-scoped Vercel Preview variables for `feat/android-native-client-final` now include database, Neon Auth, and private object-storage configuration. Secret values were not decrypted. The presence of variables does not establish that the currently deployed Vercel revision uses the candidate code or that live authenticated flows pass.
- The Render OAuth bridge service tracking `feat/android-native-client-final` has `autoDeploy=no` and `autoDeployTrigger=off`. The older OAuth service tracking `feat/android-native-client` has auto-deploy enabled but is suspended. No Render deploy was triggered.
- Do not deploy the current candidate or apply migrations until the Neon restricted-role/verifier design is proven on the actual branch, migration target and rollback are verified, Vercel/Render quota headroom is established, and the deployed revision can be tied to the exact candidate.

### Release position

- PR #31 remains open, draft, and unmerged.
- Platform and Android CI are **CI verified** on the exact candidate. Android debug APK archives are independently integrity-checked.
- The candidate is not an FWRC. Database-enforced tenant isolation, current-head Preview deployment, authenticated browser/Android end-to-end acceptance, physical-device acceptance, live object-storage operations, release signing/App Links, and operational rollback remain blocked or unverified.
- Production remains untouched. No paid provider usage, billing change, deployment, migration, RLS activation, or PR merge was performed during this continuation.
