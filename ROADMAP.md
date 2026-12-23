# Release scope and current acceptance gates (2026-12-23)

This section supersedes older aspirational and historical checklist entries below when they conflict with the current release scope.

## Scope decisions
- Local voice is experimental and optional. It is not a release requirement, and its absence must not block core product completion. Keep it isolated and off by default; retain or remove it based on maintainability and demonstrated value.
- Unreal Engine and Godot integrations are post-release work. Do not expand either integration in the current release.
- Do not add new features while the current release is incomplete. Prioritize finishing, testing, hardening, and documenting existing core functionality.
- Windows, Linux, and Android are supported targets. Do not add macOS build, CI, packaging, or support work.
- The normal operating path must remain free. Paid hosting, providers, model usage, or resource tiers may be documented as optional upgrades only. No paid usage or provisioning without explicit approval for that specific cost.
- Preview/staging deployment is authorized by the user only when release gates pass and the current free-tier quota/usage balance is verified. Production deployment remains gated on full release acceptance and a verified rollback path. No paid upgrades, overages, billing changes, or paid provisioning without separate approval.

## Core release acceptance gates
- [ ] Platform and Android CI pass on the final release candidate; archive and verify the Android debug/release build output appropriate to the current authorization.
- [ ] Complete browser and Android authentication, token refresh/expiry, tenant/workspace selection, Eve session creation/resume, approval interactions, streaming, and sign-out verification. Clearly distinguish automated CI from physical-device and live-service verification.
- [ ] Complete tenant ownership, membership revocation, authorization, and cross-tenant isolation tests across routes, sessions, workspaces, artifacts, and execution resources.
- [ ] Complete durable execution/recovery behavior, including worker restart, cancellation, output replay, process termination, workspace recovery, quotas, and orphan cleanup. Do not enable a provider for customer workloads until its operational recovery and security boundaries are verified.
- [ ] Complete the self-hosted/free-by-default operating path and document every required credential, optional paid integration, provider limitation, backup, restore, and operator procedure.
- [ ] Complete independent security review, dependency/license review, release packaging, and a release-readiness report that identifies any remaining limitations.
- [ ] Run end-to-end acceptance against an authorized Preview environment. Deployment is permitted only after provider usage and free-tier limits are checked; where live credentials, physical hardware, or account authorization are unavailable, record the gate as blocked rather than inferred complete.

## Current verified checkpoint

- Current continuation branch: `feat/android-native-client-final`. Application-code head: `a5cf867b2ec980155b75fa17a9ac53e44230806c`; documentation evidence head: `ff36447b4771320c9d87eb06a5b73a0d707f815b`.
- Platform CI passed on this head in [push run 51446461705](https://github.com/lebowskism-beep/engineering-director/actions/runs/51446461705) and [PR run 51446492408](https://github.com/lebowskism-beep/engineering-director/actions/runs/51446492408): **81 test files and 672 tests passed**, plus TypeScript, PostgreSQL Workflow schema bootstrap, application schema/migration checks against disposable PostgreSQL, concurrent tenant output quota reservations, migration dry-run safety, Ollama harness syntax, Eve/Nitro and Next.js builds, self-hosted OAuth build, application smoke test, durable Postgres Workflow evaluation, and process-restart recovery.
- Android CI passed on this exact head in [run 51446492479](https://github.com/lebowskism-beep/engineering-director/actions/runs/51446492479). All 19 job steps passed. Artifact ID `17710589752` was downloaded and verified: ZIP size 73,037,545 bytes, SHA-256 `0fc4b99e31f56141457db7be0061ed4ef90ef81fc9930eeb2c5250d6633a61e8`; contains one `app-debug.apk`, 193,210,702 bytes, SHA-256 `9faaab238394ea8f5e4ff1a20df233e0e63444cb5de64c435a579ba60f109850`. ZIP integrity passed. This is a debug APK, not a signed release package or physical-device validation. Artifact expires 2027-01-06.
- Native Neon OAuth fences stale session loads, refreshes, and authorization-code exchanges across sign-out; secure-store operations are serialized. Regression tests cover refresh/sign-out, delayed reads, and immediate reauthentication.
- Model routing requires explicit `local`, `direct`, or `gateway` selection. Local Ollama is the free route; direct OpenAI/Anthropic and Vercel AI Gateway are explicitly selected metered routes. Unset or invalid routing fails closed.
- Local/self-hosted session sandboxes default to JustBash. Vercel runtime session sandboxes fail closed unless explicitly selected. Disposable Vercel microVM execution is disabled unless the operator explicitly selects the metered provider. Sprites remains opt-in and blocked for customer workloads.
- Read-only Neon inspection on 2026-12-23 found project `engineering-director-preview` in `aws-us-east-2`, with one ready primary branch named `preview` and PostgreSQL 17.12. The database exposes the provider-owned `neon_auth` schema only. `app.schema_migrations` is absent and no application tables are present. No object-storage buckets are listed. Vercel Preview environment values for `DATABASE_URL`, `NEON_AUTH_BASE_URL`, `NEON_AUTH_COOKIE_SECRET`, `ED_WORKSPACE_STORAGE_ENDPOINT`, `ED_WORKSPACE_STORAGE_BRANCH_ID`, and `ED_WORKSPACE_STORAGE_ACCESS_KEY_ID` were checked individually and are empty. No application migration, bucket, or storage credential is verified as provisioned.
- The Neon project is within its published Free limits at the last inspection: one branch of ten, 32.4 MB logical Postgres data against a 1 GB per-branch limit, 718 seconds of compute time, 1.30 MB of public transfer against 5 GB, and no storage buckets. Current monthly CU-hour and object-storage usage are not exposed by the connected Free-plan tools; do not infer remaining quota from these figures.
- The approval-gated durable command tool propagates Eve `ctx.callId`, but live Eve workflow retry/recovery with output replay after a worker crash remains unverified.
- Sprites teardown atomically fences active processes and persists termination intents. The bounded operator-triggered reconciler is disabled by default. No scheduler is configured or running.
- No physical-device Android test, live Neon application-schema test, live workspace-object-storage test, live multi-worker/provider fault test, or independent security review is claimed complete.
- Render account inspection found two Free OAuth Preview web services: one live and one suspended. The live service's service-level `autoDeploy` remains enabled, so Blueprint auto-sync is paused and further code changes remain isolated from its watched branch. Render metrics returned no usage series; check Billing > Monthly Included Usage before deployment. Render Free services share 750 instance hours, build-pipeline minutes, and outbound bandwidth.
- The Vercel team is on Hobby. Its latest observed Production deployment from `main` failed with `NEXT_NO_VERSION`; the current continuation branch has Next.js 16.5.3 at the repository root. The Vercel Preview environment variables are branch-scoped to `feat/product-app`, not the continuation branch, and several required values are empty. Do not deploy until branch configuration, required secrets, Neon schema/storage, runtime provider selection, and Vercel usage limits are verified.
- PR #31 is the safe continuation and remains draft/unmerged. PR #29 is closed as superseded by #31. PR #26 remains the draft parent; PR #30 remains deferred. No new deployment, paid provisioning, billing change, or production migration was performed.


---

# Roadmap

## 2026-12-23: visual system
- [x] Apply a predominantly white and cool-gray spacecraft visual system to the web application, including sign-in, dashboard, workspace, chat, approvals, and OAuth surfaces.
- [x] Apply matching light surfaces and silver trim to the native Android shell, agent workspace, and approval/question controls.
- [x] Refine the material treatment with pearl-white surfaces, restrained specular highlights, soft inset bevels, and subtle graphite elevation.
- [ ] Verify the refreshed web and Android builds in CI. Preview deployment is authorized only after the release acceptance and provider quota checks pass.


## 2026-12-23: Sprites durable exec recovery groundwork
- [x] Add tenant-scoped metadata migration for remote exec process identity, lifecycle state, output offset, version, and attach lease.
- [x] Define the fenced atomic repository transaction contract and explicit process recovery boundary.
- [x] Implement the tenant/session/process-scoped SQL repository with idempotent process creation, session-info CAS, attachment leases, fencing versions, monotonic output-offset CAS, and terminal transitions.
- [x] Add mocked repository contract tests for idempotency, lease winner/loser behavior, stale-owner fencing, offset monotonicity, pre-start failure, and duplicate terminal events.
- [ ] Run concurrency and transaction tests against an isolated PostgreSQL/Neon Preview database; current tests mock the database client and do not prove live SQL concurrency.
- [x] Implement the injected Sprites WebSocket process adapter with raw byte streams, durable session IDs, fenced leases, offset replay, reconnect, and remote cancellation.
- [x] Add a bounded, bearer-authenticated operator entry point for draining up to ten due termination intents per invocation, disabled by default; document configuration and operations in `docs/SPRITES-TERMINATION-RECONCILER.md`.
- [x] Add an authenticated Sprites 2 WebSocket connector for versioned exec/attach URLs, bearer headers, typed provider failures, and remote kill requests; the server-side WebSocket transport factory remains injected.
- [x] Add connector tests for request construction, session attachment offsets, error classification, and missing-session cancellation.
- [x] Select Undici's Node WebSocket implementation and provide authenticated handshake headers; do not use browser WebSocket or put credentials in URL parameters.
- [ ] Wire the connector into the Sprites process adapter and Eve provider lifecycle.
- [ ] Prove live cancellation, output replay, file transfer, and 30-second recovery-window behavior before Eve provider integration.
- [ ] Apply no migration to Neon and provision no Fly resources until separately authorized.

## Phase 0: repository baseline
- [x] Confirm repository was empty.
- [x] Establish first recoverable Git commit.
- [x] Create isolated feature branch.

## Phase 1: safe agent foundation
- [x] Eve agent definition and operating instructions.
- [x] Deterministic action classification.
- [x] Repository target validation.
- [x] Structured planning tool.
- [x] Architect and QA reviewer subagents.
- [x] Project documentation and CI workflow.
- [x] Verify dependency installation, typecheck, unit tests, and Eve build.

## Phase 2: read-only project inspection
- [x] Add a fixed-host, GET-only GitHub API adapter.
- [x] Inspect repository metadata.
- [x] List repository directory entries with a bounded result.
- [x] Read bounded UTF-8 text files.
- [x] Validate repository targets, paths, refs, permissions, and response sizes.
- [x] Support unauthenticated reads of public repositories; keep optional fine-grained token support for private repositories.
- [ ] Verify live public-repository inspection in an Eve session.
- [ ] Verify live private-repository inspection with an optional fine-grained token.
- [ ] Generate architecture inventory and risk report from inspected evidence.

## Phase 3: controlled workspace and execution
- [x] Define sandbox trust boundaries, deny-all network policy, and execution evidence contract.
- [x] Use Eve's native per-session sandbox API for file staging/editing; add the direct Vercel Sandbox SDK only for disposable per-invocation code execution.
- [x] Configure Vercel Sandbox to use one vCPU and deny-all network; use constrained just-bash locally.
- [x] Introduce a provider-neutral execution contract and isolate Vercel SDK creation behind one adapter for test execution, dependency bundle creation, snapshot-backed installation, cancellation, and cleanup.
- [ ] Complete the second-provider evaluation in `docs/ADR-0002-EXECUTION-PROVIDER-PORTABILITY.md`; Daytona is the preferred first adapter candidate, pending verification that the account tier supports VM isolation and explicit deny-all egress. Do not provision an account or enable workloads until security, spend, retention, and quota controls are verified.
- [ ] Implement and independently validate a second execution provider; do not switch production workloads until it passes the deny-network, filesystem-isolation, resource-limit, cancellation, snapshot, and cleanup conformance suite.
- [ ] Provision a private Neon Object Storage bucket on the isolated Preview project after confirming the free-plan limit and credential scope. Read-only inspection on 2026-12-23 found no buckets on its `preview` branch; no live object-storage operation is verified.
- [x] Remove the Preview branch's seven-day expiration so it can be used for ongoing integration work. The Free plan does not support branch protection, so this branch is persistent but not deletion-protected and is not a durable customer-data target.
- [x] Add the server-only Neon S3 adapter with branch endpoint validation, path-style SigV4 requests, tenant/workspace content-addressed keys, 25 MB bounds, cancellation, and SHA-256 upload/download verification.
- [x] Provision and rotate a dedicated `storage:read` + `storage:write` credential scoped to the isolated Preview branch; the replacement credential expires 2027-03-22 and is stored only in encrypted Vercel Preview environment variables for `feat/product-app`.
- [x] Implement the bounded gzip-compressed workspace snapshot codec, canonical manifest, file digests, source-baseline metadata, and safe decode validation.
- [x] Implement the Postgres snapshot intent/commit lifecycle and server-side storage saga, including existing-object verification and reconciliation marking after uncertain side effects.
- [x] Add the approval-gated `checkpoint_workspace` tool using the durable workspace operation lease; it excludes sensitive paths and high-confidence credential patterns.
- [ ] Apply `0003_workspace_snapshots` to the isolated Neon Preview project only after the migration target and recovery boundary are confirmed. Current read-only inspection found no `app` schema or migration ledger; no application migration is verified as applied.
- [x] Complete CI verification for the integrated checkpoint workflow: run #1938 on code commit `b8ddfb9` passed PostgreSQL schema/migration checks, TypeScript typecheck, 437 tests across 56 files, and both Next.js and Eve/Nitro production builds. Latest documentation-only head `140040d` also passed runs #1940 and #1941.
- [ ] Apply migration `0003_workspace_snapshots.sql` to the isolated Neon Preview project only after target verification and an explicit migration go-ahead. The current database has no application migration record or snapshot table.
- [ ] Deploy current feature-branch head `140040d` to protected Vercel Preview after the Hobby deployment quota resets, then verify real Neon Object Storage PUT/GET/read-back/integrity/delete and checkpoint creation. The current READY deployment is older (`1fbc05c`); the replacement attempt was rejected with HTTP 402 at the 100-deployments-per-day quota. No billing or plan changes were made.
- [x] Add approval-gated checkpoint restore for the latest committed checkpoint into an empty session workspace, with tenant/repository/revision checks, bounded archive verification, sensitive-path/secret checks, workspace-capacity preflight, file read-back verification, baseline metadata restoration, and a durable fenced operation.
- [ ] Extend restore to non-empty workspaces with a durable pre-restore safety checkpoint and rollback; implement interrupted-operation reconciliation, workspace unquarantine, orphan-object cleanup, and lifecycle garbage collection. Keep verified npm artifacts on temporary snapshots until a durable artifact registry is designed.
- [x] Add scoped workspace file read/write tools using `ctx.getSandbox()`.
- [x] Add path traversal, absolute path, control-character, invalid-segment, NUL-content, and 100 KB size validation.
- [x] Stage individual GitHub text files into the sandbox at immutable commit SHAs without passing credentials to the VM.
- [x] Store baseline digests and immutable commit references in trusted Eve session state; re-fetch original source for diffs instead of storing baseline files in the workspace.
- [x] Add bounded unified diff review using a fixed command and shell-quoted paths.
- [x] Add unit tests for path validation, staging safety, diff review, and mocked sandbox tool contracts.
- [x] Add fail-closed aggregate workspace checks (20 MB / 400 files) for writes and repository staging.
- [ ] Replace best-effort quota checks with concurrency-safe, provider-enforced limits before public multi-user release.
- [x] Record the concurrency, replay-safety, immutable-snapshot, tenant-ownership, quota, and fault-injection design in `docs/CONCURRENCY_AND_IDEMPOTENCY.md`.
- [x] Implement database-level workspace operation claims, lease renewal, completion, actor-bound idempotency, fencing-token allocation/checks, expired-lease quarantine, quota finalization, and audit records. Wire durable operation claims, leases, fencing checks, and idempotent replay into workspace file writes and GitHub file staging.
- [ ] Complete live concurrency/fault-injection verification and extend durable operation recovery, quota reservation, and artifact garbage collection. Workspace file writes, staging, and checkpoint creation use exclusive fenced leases; approved test/install snapshot collection uses a shared row lock. Checkpoint interruption recovery and full fault-injection verification remain open.
- [x] Create and link the Engineering Director Vercel project to the GitHub repository. The initial project-creation action also produced a production-target deployment of the existing empty `main` baseline; no feature branch was merged or released.
- [x] Pin the Vercel project runtime to Node 24.x, matching the tested runtime and avoiding automatic selection of Node 26 from the broad `>=24` package engine range.
- [x] Disable automatic Git-triggered Vercel deployments in `vercel.json`; create Preview deployments deliberately after verification to preserve the deployment quota.
- [x] Commit `pnpm-lock.yaml` and enforce `pnpm install --frozen-lockfile` in CI.
- [ ] Complete the live Preview/Eve/sandbox verification listed above after the deployment quota resets. Automatic Git deployments remain disabled in `vercel.json`.
- [x] Connect Neon through the Vercel Marketplace Free plan and verify database/auth environment variables are present for Preview and Production; secret values remain unread.
- [x] Confirm Neon project `neon-engineer` is Free plan in `aws-us-east-1`, PostgreSQL 18; the primary `main` branch is the Vercel production branch. Created a separate `engineering-director-preview` branch (`br-morning-bar-bm4iwmge`) with a 0.25 CU endpoint and seven-day expiry; the app's feature Preview environment is scoped to that branch.
- [ ] Apply and verify the initial tenant/workspace/session/approval/operation/quota/audit schema on the isolated Neon Preview project. Current live inspection shows the application schema is absent.
- [x] Add a guarded, checksum-aware migration runner with a session advisory lock, explicit non-production target, direct-connection requirement, and dry-run default; CI verifies the dry-run path.
- [ ] Apply `0001_application_foundation` and `0002_user_model_preferences` to the isolated Neon Preview project only after explicit target verification and migration authorization. The current database has no `app.schema_migrations` table or application tables.
- [x] Add a request-scoped Neon Pool transaction boundary with bounded serializable transactions, statement/lock timeouts, rollback, and deterministic cleanup; mocked lifecycle tests are included.
- [x] Add a parameterized active-tenant-membership lookup that requires both membership and tenant status to be active.
- [x] Add Neon Managed Better Auth JWT signature/expiry/subject verification in Eve AuthFn, require an active tenant membership on each route request, and namespace Eve principals by tenant+user.
- [x] Add a helper that reads tenant identity only from Eve's verified session context, never from model tool arguments.
- [x] Require Neon Managed Better Auth JWTs to use EdDSA and the exact Auth URL origin for both issuer and audience; local tests reject wrong issuers, wrong audiences, expired tokens, and the full Auth URL path incorrectly used as issuer/audience.
- [x] Verify real Neon session and OAuth access-token profiles against Preview JWKS using a live Authorization Code + PKCE flow. Confirmed separate issuers, audiences, `typ: at+jwt`, client binding, and cross-profile rejection; implemented separate backend verifiers. JWKS rotation, browser cookie lifecycle, trusted-domain behavior, and end-to-end tenant switching remain separate verification items.
- [x] Add tenant-scoped repository methods and CI-tested transaction primitives for membership checks, operation idempotency, fencing tokens, and lease claims.
- [ ] Run the same membership, lease, replay, and fencing tests against live Neon with concurrent fault injection.
- [x] Implement Neon Managed Better Auth JWT verification in Eve AuthFn using the configured JWKS URL, required subject/expiration claims, and active tenant-membership resolution; preserve Eve's built-in session-member guard.
- [ ] Enforce tenant ownership for custom routes, workspaces, and resources; test tenant switching and membership revocation.
- [x] Add bounded static syntax validation for JavaScript, TypeScript, and JSON without executing repository code.
- [x] Audit shared-sandbox execution and remove the Node test tool because untrusted tests could access baseline and sibling repository files.
- [x] Build a disposable per-invocation Vercel microVM that receives only the selected repository's tracked working files and cannot access trusted baselines or sibling workspaces.
- [x] Add read-only Node dependency manifest analysis for package manager declarations, staged lockfiles, dependency requests, Node engine, and install lifecycle script names.
- [x] Add read-only npm lockfile v2/v3 inspection for tarball origins, integrity metadata shape, local links, and install-script flags.
- [x] Add a pure npm artifact SRI verifier for already-supplied bytes; trusted artifact acquisition and sandbox transfer remain separate work.
- [x] Add a narrow dependency-free Node built-in test runner in the disposable microVM with deny-all network, no credentials, 1 vCPU/2 GB memory, 30-second command timeout, and bounded output.
- [x] Add a read-only npm dependency plan bound to one immutable commit, exact npm version pin, strong SRI, fixed registry origin, and a 100-package cap; require explicit user approval before acquisition.
- [x] Integrate exact npm CLI metadata resolution, trusted archive acquisition, archive preflight, a separately hashed toolchain record in the immutable bundle manifest, manual safe extraction, exact CLI-version verification, and invocation of the pinned CLI during offline installation.
- [x] Complete CI for the integrated npm CLI workflow: 373 tests across 49 files, PostgreSQL migration checks, TypeScript typecheck, and production Next.js/Eve build passed in run #51160877655.
- [ ] Verify the real npm CLI registry archive, approval prompts, and complete acquisition/install flow in a live hosted microVM session.
- [ ] Enable dependency-bearing execution for general use after live approval/microVM verification, end-to-end workspace/baseline provenance review, durable bundle lifecycle, and account-level spend/concurrency controls are complete.
- [x] Document the trusted npm acquisition threat model, fixed-origin/no-redirect policy, streaming limits, integrity gate, and separate offline-install requirements.
- [x] Implement an internal single-artifact trusted downloader primitive with fixed-origin/no-redirect policy, streaming byte cap, timeout/cancellation, and SRI verification; not exposed as an agent tool.
- [x] Add a pure npm lockfile package selector that derives tarball URL and integrity only from an existing v2/v3 lockfile entry.
- [x] Add an internal immutable-lockfile broker that fetches package-lock.json at a full commit SHA, derives the selected package URL/hash from the lockfile, downloads it through the fixed-origin verifier, and independently verifies returned bytes.
- [x] Add an always-approval-gated `acquire_npm_dependency_bundle` tool and `install_npm_dependencies` tool around the internal snapshot-backed npm offline install/test runner. The tools and exact npm CLI toolchain are CI-verified but not live-hosted-verified; live approval-flow verification, durable storage, and account-level quotas remain open.
- [x] Bind dependency-free and dependency-enabled execution approvals to trusted per-repository workspace revisions; invalidate approvals during and after workspace writes/staging and recheck after complete snapshot collection.
- [ ] Verify static validation and project inspection in a live Eve session.
- [ ] Complete independent security review.
- [x] Pin Eve and its AI SDK peer to explicitly published compatible versions after CI encountered an unavailable peer tarball.
- [x] Verify the dependency-free and dependency-enabled runner code through CI dependency installation, TypeScript typecheck, unit tests, and Eve build; live hosted approval and microVM execution remain unverified.
- [x] Add bounded npm tarball preflight using a pinned parser, gzip expansion limits, entry/path/type validation, and no extraction.
- [x] Add an internal npm v3 graph-acquisition coordinator and Vercel Sandbox snapshot adapter with deny-network execution, content-addressed artifacts, archive preflight, aggregate budgets, and rollback on pre-commit failure.
- [x] Forward cancellation through the npm bundle acquisition microVM lifecycle, including creation, setup, artifact staging, archive preflight, and snapshot creation; add signal-forwarding regression coverage.

## Phase 5: customer-facing platform
- [x] Implement the Next.js application shell, Neon Managed Better Auth sign-in/sign-up client and same-origin auth proxy, tenant/workspace APIs, repository workspace picker, and Eve chat interface.
- [ ] Deploy the current integrated app head to a protected Vercel Preview and complete authenticated browser sign-up/sign-in, JWT retrieval, workspace creation, Eve session startup, approval interactions, and session recovery. Earlier unauthenticated smoke checks passed on an older Preview, but do not verify the current branch head.
- [x] Add idempotent server-side first-tenant bootstrap: first authenticated access creates a Personal workspace and owner membership atomically; users with one membership are auto-selected and multi-tenant users must explicitly select.
- [x] Add idempotent tenant-scoped workspace provisioning service with canonical GitHub repository validation, role checks, audit events, and replay-safe creation.
- [x] Add an idempotent tenant-scoped Eve session registry and `register_current_session` tool that binds the verified Eve principal to the selected active workspace.
- [x] Add `create_workspace` as an authenticated tenant-scoped Eve tool with a session/repository idempotency key.
- [x] Automatically select a user's only active workspace; require explicit workspace selection when several exist.
- [x] Build browser sign-up/sign-in, tenant selection, repository workspace picker, and agent chat shell.
- [x] Add per-user model selection backed by a server-validated live AI Gateway allowlist (GPT-5.4 Mini, GPT-5.5, Claude Sonnet 5.5) and dynamic Eve model routing.
- [x] Set an active $10 monthly project AI Gateway budget, including BYOK usage, with 50/75/100% alerts; current spend is $0.
- [ ] Activate AI Gateway credits by adding a payment card or configure a provider credential, then verify a live model call. Vercel rejected the test call until a payment card is added.
- [x] Add named organization creation with idempotent tenant provisioning and owner membership.
- [ ] Add invitations and membership management.
- [ ] Verify the complete browser-to-Eve flow on a protected Preview deployment.
- [ ] Extend durable operation-ledger coverage to dependency bundle acquisition, installation, execution, and artifact reference persistence; add reconciliation and garbage collection.
- [ ] Add role-aware permissions, tenant administration, membership invitations/revocation, and account settings.
- [ ] Add accessible beginner and advanced engineering workflows with clear plan, approval, execution, test, and review states.

## Phase 4: approvals and durable delivery
- [ ] Add durable audit records for approval requests, user decisions, tool execution, and results; verify approval prompts end-to-end in a live hosted session.
- [ ] Add specialist review orchestration and bounded retries.
- [ ] Add release readiness checks.
- [ ] Add GitHub write tools behind exact-action human approval.
- [ ] Add deployment tools behind explicit human approval.
- [ ] Add evaluations for security, recovery, quality, and interruption handling.

## Release policy
No production deployment is configured or permitted by default. A human must explicitly authorize any production release. Automatic Git deployments are disabled; GitHub is the source of truth and Preview deployments are created deliberately after verification.


## Phase 6: Android-first native client and Vercel-independent runtime

- [ ] Verify Neon Managed Better Auth JWT acquisition and refresh using the pinned SDK from an Expo/React Native runtime. Existing application APIs currently accept Bearer JWTs; do not switch them to client-supplied identity or weaken server verification.
- [ ] Verify mobile sign-in, secure session persistence, sign-out, expiry recovery, and OAuth deep-link/trusted-origin behavior against the actual Neon Managed Better Auth service.
- [x] Add a reusable authenticated Eve Client transport adapter with dynamic Bearer JWT, tenant/workspace scope headers, injectable fetch, HTTPS enforcement, and unit tests. CI typecheck and unit tests pass.
- [x] Scaffold the native Expo Android app under `apps/android`, with the Neon Preview PKCE flow, secure token storage/refresh, organization/workspace selection, authenticated Eve transport, streamed native agent workspace, and human-in-the-loop approval/question UI. The earlier app revision built and uploaded a debug APK in run `51253879557`; the current approval/question revision still needs its own APK build and physical-device verification.
- [ ] Verify the Expo/React Native transport, streaming, approval interaction, and reconnect/resume behavior on a real Android device.
- [ ] Verify Neon Managed Better Auth sign-in, token retrieval, secure cookie/session persistence, refresh, and sign-out on a real Android runtime. The generic Better Auth Expo plugin cannot be assumed compatible with the managed Neon service.
- [x] Create the Expo + React Native Android application with native screens and navigation. Do not use a WebView wrapper.
- [x] Add GitHub Actions Android typecheck/build and debug APK artifact workflow. Keep signing keys out of Git. The workflow currently runs TypeScript, Expo compatibility, Metro export, native prebuild, Gradle `assembleDebug`, and artifact upload.
- [x] Add exact `@workflow/world-postgres@5.8.1` dependency and lockfile; conditionally select it in `agent/agent.ts` through `experimental.workflow.world` when `WORKFLOW_TARGET_WORLD` is explicitly set. CI bootstraps the package schema, builds Eve with Postgres selected, starts the self-hosted Next.js/Eve process with an ephemeral 32-byte encryption key, and passes `/eve/v1/health`.
- [x] Add a CI-only deterministic Eve model and offline Postgres Workflow eval. It invokes a test-only workflow tool, executes two persisted steps separated by a durable sleep, and verifies the completed result without paid model calls. The probe tool is only exposed when `EVE_MOCK_MODEL=1`.
- [x] Verify recovery of an unfinished Postgres-backed workflow after forcibly terminating and restarting the Eve process. The CI-only deterministic eval waits for a persisted started checkpoint, stops the Eve process group, starts a fresh process against the same PostgreSQL database, and verifies the workflow completes. Push run #51200491297 and PR run #51200499308 passed on commit `0af0538`. This is a narrow Workflow-engine recovery test, not proof of real customer-session, approval, stream-event, callback, schedule, or multi-replica recovery. Production still requires a direct/session-mode Neon connection (not transaction pooling), stable key custody/rotation, conservative worker/pool sizing (initially 4 workers / 6 connections), and public-ingress protection for the unauthenticated internal Workflow flow route. Eve's `withEve` Next.js integration starts the agent as a separate service; generic Workflow SDK `instrumentation.ts` is not used for this Eve integration.
- [x] Validate the existing `withEve` Next.js integration on a self-hosted Node process: CI runs `eve build`, `next build`, `next start`, and checks `/eve/v1/health` successfully with the encrypted Postgres world selected. CI also asserts the unauthenticated internal Workflow flow endpoint returns 404 through the public Next.js origin. The offline workflow eval and forced Eve-process restart recovery eval pass. Real customer-session/approval/stream persistence, callbacks, schedules, graceful shutdown, multi-replica behavior, and deployed-edge route protection remain pending.
- [ ] Evaluate Render as a single Node Web Service for Next.js + embedded Eve. Free instances spin down and are not a durable-agent production target; obtain explicit approval for any paid service before provisioning.
- [ ] Implement and verify a non-Vercel isolated execution provider behind `ExecutionProvider` for disposable test/install jobs. Vercel Sandbox remains the only current enabled adapter.
- [ ] Separately implement a non-Vercel Eve session-sandbox provider with `defineSandboxProvider` from `eve/sandbox/provider`. It must provide idempotent per-session start, cross-process resume, durable provider state, idle stop, idempotent deletion, file/command I/O, and a verified external deny-all network boundary. The disposable execution adapter does not replace this long-lived session workspace contract.
- [x] Isolate Vercel OIDC to the legacy Vercel runtime. Web and native clients use Neon Managed Better Auth Bearer JWTs; the self-hosted `withEve` Next.js proxy forwards the caller's Authorization header to the local Eve service and does not require a separate service principal. Eve's Vercel output-service route has a platform-level OIDC caller, so `vercelOidc()` remains conditional on `VERCEL=1` until Vercel routing is retired. Remove it at final Vercel cutover; do not add a host-neutral service identity unless a real server-to-server caller is introduced.
- [ ] Replace the current Vercel AI Gateway dependency with direct provider SDKs or an independent gateway while preserving model allowlists, per-user preferences, server-only credentials, streaming/tool compatibility, and spend controls.
- [ ] Complete end-to-end Android install, authentication, workspace selection, Eve chat, approvals, and session recovery tests.
- [ ] Obtain explicit approval before creating paid hosting/execution resources, configuring signing credentials, or publishing a release APK.

Architecture decision: docs/ADR-0003-ANDROID-CLIENT-AND-SELF-HOSTED-PLATFORM.md. Phase 6 is partially implemented: CI run #51205906326 passed on commit `d0e8196`, including Postgres world selection/schema bootstrap, encrypted runtime startup, self-hosted Eve health check, durable workflow execution, forced-process-restart recovery, and the production Next.js OAuth pages route/security-header test. A separate free Render Node service now hosts the Preview-only OAuth Next.js app, with a generated private cookie secret. Its URL is on the Preview branch's trusted-origin list and is configured as the OAuth login/consent page, and the Neon OAuth server is enabled only for contract testing with one public PKCE client linked to the temporary `https://api.engineering-director.test` resource. A live Preview Authorization Code + PKCE contract test now passes, and the backend has distinct strict session-JWT and OAuth access-token verification profiles with cross-profile rejection tests. The main product backend is not deployed there. Real customer-session recovery, Android-native token acquisition/refresh and device testing, alternate sandbox provider, and production topology gates remain open.

## Native Android Preview checkpoint (2026-12-22)

- [x] Scaffold the isolated Expo SDK 58 / React Native 0.88 native Android application with a separate npm lockfile.
- [x] Implement the Preview Authorization Code + PKCE client, state/issuer/callback checks, Android SecureStore persistence, access-token refresh and rotation, and authenticated tenant/workspace API access.
- [x] Add authenticated Eve health-check integration using the shared mobile transport and native fetch implementation.
- [x] Build and upload a real debug APK in GitHub Actions. Android CI run #51213048749 passed on commit `4ae5b1453f33a5427ed814cb3c04e453c46eb238`; Gradle `assembleDebug` and artifact upload both passed. Artifact `engineering-director-android-debug` is 48,884,530 bytes and expires 2027-01-06.
- [x] Re-run the full platform CI on the same commit. Run #51213048863 passed PostgreSQL schema/bootstrap and migrations, migration dry-run safety, TypeScript, unit tests, Eve/Nitro and Next.js builds, OAuth-pages production-server test, self-hosted health and internal Workflow-route exposure checks, durable Postgres Workflow evaluation, and forced-process-restart recovery.
- [ ] Install the APK on a physical Android device and verify the actual Preview sign-in callback, persisted session, refresh/rotation, organization/workspace selection, and live Eve interaction.
- [ ] Replace the Preview custom-scheme callback with a verified Android App Link and release certificate fingerprint before public distribution.
- [x] Build the first native agent session/chat experience with Eve session creation/attachment, streamed replies, tool/task activity, cooperative cancellation, transcript restoration, and native approval/question decisions. Physical-device reconnect/resume and end-to-end live Preview behavior remain unverified.
- [ ] Complete Vercel Sandbox and AI Gateway replacement, production security review, quotas, and live concurrency/fault-injection gates before public multi-user release.

Latest verification is on the open draft PR #29. The debug artifact is a test build only; no release signing key, production OAuth client/resource, production API host, or production deployment is configured.

## Native agent workspace increment (2026-12-22)

- [x] Add the first native agent workspace UI using the pinned Eve TypeScript Client SDK, not a hand-written HTTP/NDJSON protocol.
- [x] Submit a first instruction by creating a durable Eve session; send follow-up instructions to the existing session.
- [x] Stream assistant content deltas and completion events, and surface tool/task activity events.
- [x] Persist the active Eve session ID through Android SecureStore and restore the server-side transcript with an Eve session snapshot after app restart.
- [x] Add a cooperative stop action targeting the active Eve session.
- [x] Verify Android TypeScript, Metro export, native project generation, and the earlier debug APK build. Main platform CI passes; the current approval/question APK build is tracked in run #51256688938.
- [x] Add native approval/question decision controls. The app submits choices and free-text answers using Eve's typed Client SDK and original interaction IDs, restores pending requests from durable history, and waits for authoritative settlement.
- [ ] Add session history/listing, reconnect UX, structured tool output, and real device testing.


## Native Android human-in-the-loop controls (2026-12-23)

- [x] Render native approval and question cards from Eve's durable session projection.
- [x] Submit approve/deny, structured option, and free-text answers through the pinned Eve Client SDK using the original interaction ID.
- [x] Rebuild pending interactions from session snapshots after app restoration; keep sign-in interactions on their separate authentication path.
- [x] Track submitted responses separately from final interaction settlement so the UI cannot resubmit an answer while Eve is still processing it.
- [x] Require the authoritative `interaction.settled` event before displaying the final outcome.
- [x] Latest platform CI run #51256139771 passed, including typecheck, unit tests, application builds, self-hosted runtime checks, durable Workflow execution, and process-restart recovery.
- [x] Android CI run #51256688938 passed the complete pipeline, including Gradle `assembleDebug` and artifact upload for the native approval/question UI. Artifact `engineering-director-android-debug` is 48,884,533 bytes, SHA-256 `9fff9360ebb32fc3e593d328ce9e95ce18086b51d3ad3882ace07016c2ac9f2b`, and expires 2027-01-06.
- [ ] Install on a physical Android device and verify real approval, denial, question, free-text, interruption, and app-restart flows.

## Vercel exit: sandbox provider evaluation (2026-12-23)

- [x] Confirm the custom Eve session-sandbox provider API exists in the exact locked Eve 1.24.0 release; no Eve upgrade is required for a custom provider.
- [x] Review Fly's published Eve adapter and identify its fail-open crash window: it creates a running Sprite before applying deny-all egress and does not re-verify policy on an existing Sprite.
- [x] Verify the Sprites 2 API supports creating a stopped Sprite with `start: false`; the current JavaScript SDK does not expose that option.
- [ ] Design a hardened adapter that creates stopped, applies and reads back host-enforced deny-all, and only then permits execution.
- [ ] Add contract tests for duplicate start races, process interruption between create/policy/start, resume policy verification, cancellation, cleanup, and tenant isolation.
- [ ] Obtain explicit authorization before creating a Fly account/token or any Sprite. The first proof must use no customer repository or secrets.
- [ ] Prove deny-all against HTTP, DNS, raw TCP/UDP, IPv4/IPv6, metadata/private ranges, and policy state after stop/resume.
- [ ] Complete separate migration of the disposable execution adapter, Vercel AI Gateway routing, and Vercel OIDC service-caller path.

## Vercel AI Gateway removal (2026-12-23)

- [x] Verify Eve 1.24.0 supports direct AI SDK model instances and includes first-party OpenAI/Anthropic helpers.
- [x] Identify the current Gateway routing point: the root agent's dynamic selector returns string model IDs.
- [x] Implement an allowlisted direct-provider model factory behind `ENGINEERING_DIRECT_MODEL_ROUTING=direct`, preserving the Gateway default until live credentials and checks are ready.
- [x] Add explicit verified context-window values for each currently supported direct model.
- [x] Define and verify provider-native model context-window metadata for the current direct-provider allowlist.
- [ ] Audit compaction, subagents, dynamic subagents, decision/approval models, `auto()` choices/fallbacks, and delegated model lists for hidden Gateway paths.
- [ ] Establish the authorized server-side provider credential strategy; never treat a Vercel Gateway key as a direct provider key.
- [ ] Verify direct-provider tool calling, streaming, token usage, cancellation, compaction, and failure handling before removing Gateway credentials/dependencies.

## Fly Sprites 2 secure provisioning prototype

- [x] Implement deterministic, namespace-scoped Sprite identity using a hash of the Eve session ID.
- [x] Create Sprites stopped (`start: false`) with bounded resources and ownership metadata.
- [x] Apply and read back the exact host-enforced deny-all policy before start.
- [x] Verify resource ownership on deterministic-name collisions.
- [x] Re-verify policy after startup and stop/fail closed on drift.
- [x] Add injected-HTTP unit tests for create ordering, policy refusal, ownership collision, and post-start policy drift.
- [ ] Run typecheck and full unit tests for the prototype.
- [ ] Add concurrency and process-interruption fault injection around create, policy, and start.
- [ ] Complete the authenticated Sprites WebSocket connector, file operations, and Eve `SandboxConnection` provider lifecycle.
- [ ] Validate against one explicitly authorized Fly Sprite with no customer source or credentials.
- [ ] Prove WebSocket process reattachment within Sprites' 30-second disconnect window and process-lost behavior after the window expires. Output is currently at-least-once at the worker-crash boundary; exactly-once delivery is not claimed.
## Vercel OIDC retirement

- [x] Verify self-hosted `withEve` forwards the caller Bearer token to the local Eve service and Neon Managed Auth remains the verifier.
- [x] Confirm the only application `vercelOidc()` path is conditional on `VERCEL === "1"` for legacy Vercel output-service calls.
- [ ] Remove the conditional OIDC import/path together with the final Vercel runtime/output-service retirement. Do not add replacement service auth for the self-hosted same-origin path.


## Sprites 2 Eve provider contract research (2026-12-23)

- [x] Retrieve and review the exact Eve 1.24.0 `SandboxConnection` and lifecycle type definitions from the pinned release source.
- [x] Confirm that Eve's provider state is returned at sandbox start and has no connection-level update callback for exec sessions created later.
- [x] Identify the need for a shared durable exec-session registry; `ctx.storagePath` is host-local and is not a cross-worker durability guarantee.
- [x] Record the byte-level Sprites WebSocket frame protocol and 30-second reattach constraint.
- [x] Specify and implement the tenant-scoped SQL registry's atomic attach claim, offset advancement, version fencing, and lease expiry.
- [x] Add CI migration application and PostgreSQL constraint tests for tenant binding, uniqueness, lifecycle invariants, and offsets. Multi-worker concurrency still needs a live shared-database test.
- [x] Implement the injected Sprites exec process coordinator: idempotent spawn intent, session-info persistence, attachment leases, raw stdout/stderr streaming, combined byte-offset persistence, transient reconnect, stdin EOF, and remote-kill contract.
- [x] Add fake-socket tests for initial output, exit persistence, transient reconnect from the committed offset, and duplicate-spawn refusal. Latest adapter tests are awaiting CI verification.
- [x] Implement the concrete authenticated Undici WebSocket connector and validate the Sprites 2 handshake/query contract.
- [ ] Add fault-injection tests for cancellation, worker crash between stream delivery and offset commit, lease expiry, token refresh, and remote process-tree termination.
- [x] Implement workspace-scoped binary file transfer and path validation through exec stdin, atomic replacement, and symlink containment.
- [x] Implement and test the initial Eve provider lifecycle behind an explicit opt-in. Live provider conformance and crash-safe in-flight command recovery remain outstanding.
- [ ] Obtain explicit authorization before provisioning a no-customer-data Fly proof resource.
- Contract detail: `docs/SPRITES-EVE-ADAPTER-CONTRACT.md`.

- [x] Add a dependency-free Sprites exec WebSocket frame codec for raw stdout/stderr bytes, exit status, initial session metadata, stdin, and EOF.
- [x] Add focused protocol tests for binary preservation, malformed frames, session-info validation, and stdin framing. CI runs #51263231272 and #51263231308 are queued/pending on this checkpoint; do not treat the tests as passed until those runs finish.


## Sprites process adapter implementation (2026-12-23)

- [x] Implement `src/sandbox/sprites/exec-process-adapter.ts` using injected transport and transaction dependencies, keeping the network client testable and credentials outside the adapter.
- [x] Persist the remote session ID before returning a process handle and fence attachment ownership with the SQL registry.
- [x] Stream stdout/stderr as opaque bytes, persist one combined output byte offset, and reattach transiently disconnected processes using the remote session ID and committed offset.
- [x] Send stdin EOF for non-interactive commands and after worker recovery, because the original worker's writable stdin cannot survive a restart.
- [x] Preserve running registry state on token expiry so a replacement worker with refreshed credentials can recover after the old lease expires.
- [x] Document the unavoidable at-least-once output boundary between a ReadableStream enqueue and SQL offset commit. The Eve byte-stream API has no acknowledgement hook for exactly-once delivery.
- [ ] Await CI validation of adapter unit tests and complete Android debug APK build.
- [ ] Add a concrete authenticated WebSocket connector, cancellation fault injection, file transfer, and Eve provider lifecycle.


## Sprites 2 transport and filesystem progress (2026-12-23)

- [x] Add a concrete authenticated Undici WebSocket connector with the pinned Sprites API version, preflight access checks, non-TTY mode, detachable stdin, output-offset attachment, close-code mapping, and remote process termination.
- [x] Bound access and WebSocket handshake waits. Preserve early WebSocket frames while the handshake-open promise resolves.
- [x] Keep model-authored command text out of WebSocket URLs by staging a uniquely named temporary script through the HTTPS file-write request body. The script self-removes on execution; the working directory must be writable by the sandbox user.
- [x] Reject environment forwarding until a separate secret-delivery contract exists. Do not pass credentials in query strings.
- [x] Implement workspace-scoped read/write/remove operations with binary preservation, size limits, lexical path checks, remote realpath/symlink checks, and explicit recursive-delete semantics.
- [x] Write workspace files through exec stdin as the sandbox user using a temporary file and atomic rename. Do not use the Sprites 2 HTTP file-write endpoint for ordinary workspace files because it creates root-owned files.
- [x] Add bounded WebSocket output buffering and stdin backpressure.
- [ ] Add fault-injection for worker failure between stream delivery and offset commit.
- [ ] Complete shared-database concurrency tests, token-refresh recovery tests, and process-tree termination tests.
- [x] Wire the tested transport/filesystem adapters into the Eve session provider behind `ENGINEERING_DIRECTOR_SANDBOX_PROVIDER=sprites`.
- [x] Implement a first-party approval-gated durable command tool keyed by Eve `ctx.callId`, with deterministic provider process identity and payload-hash conflict protection; retries can attach to the same durable process instead of silently launching a different command.
- [ ] Prove Eve workflow retry/recovery replays the same call ID and restores output delivery after a worker crash; the provider can reattach, but the complete live Eve orchestration path remains unverified.
- [ ] Await CI for the latest connector/filesystem changes. No Neon migration or live Sprite resource has been created.
- Contract: `docs/SPRITES-EVE-ADAPTER-CONTRACT.md`.


## Current Sprites provider checkpoint (2026-12-23)

- [x] Tenant-bound session registration and deterministic Sprite identity.
- [x] Fail-closed resume: verify exact Sprite identity and deny-all policy before starting an existing stopped resource; never recreate a missing resource during resume.
- [x] Idle stop and session-end delete with active process registry fencing.
- [x] Reject command working directories outside the workspace and reject environment forwarding until a secret-safe transport exists.
- [ ] Latest CI and Android APK verification must pass before considering this checkpoint validated.
- [ ] No live Sprite, Fly account, token, or paid resource has been provisioned. Sprites 2 compliance/data-residency limitations must be resolved before production use.
- [x] A first-party approval-gated durable command service uses Eve `ctx.callId` and a payload hash to identify the remote process; the output-chunk ledger and adapter support process reattachment.
- [ ] Verify live Eve workflow replay after worker loss, including call-ID stability, output replay, and tool-result completion. The end-to-end recovery contract is not yet proven.
