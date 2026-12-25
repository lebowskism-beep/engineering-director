## OAuth sign-in viewport (2026-12-23)

- Applied the fixed, safe-area-aware viewport behavior to the OAuth sign-in route as well as the primary sign-in surface. Short-height layouts now reduce card, form, and control spacing rather than allowing the document to scroll.

## Sprites Eve session provider (2026-12-23)

- Added an opt-in Eve provider backed by the authenticated Sprites 2 WebSocket connector, tenant-scoped exec registry, and workspace-scoped filesystem adapter.
- Added tenant/workspace session registration, deterministic Sprite identity, fail-closed resume with deny-all policy re-verification, workspace bootstrap, idle stop, session-end deletion, and process-registry fencing.
- Added provider lifecycle tests with fake control-plane and process dependencies. The provider is not enabled by default and has not been validated against a live Sprite.
- Documented the Eve 1.24 limitation: sandbox sessions can resume, but in-flight process handles remain worker-local. A durable command tool keyed by `ctx.callId` and a separate output-chunk ledger are still required for worker-crash-safe command execution.

## Model catalog refresh (2026-12-23)

- Added OpenAI GPT-6.3 Astra, GPT-6.2 Sol, GPT-6.1 Terra, GPT-6 Luna, and Anthropic Claude Sonnet 5.6 as selectable catalog entries while retaining the previous GPT-5.5 and Sonnet 5.5 options.
- Model catalog entries use provider API IDs; direct routing and tool-streaming conformance remain separate validation work.

## Sprites process lifecycle hardening (2026-12-23)

- Keep attachment leases renewed while stdout/stderr backpressure pauses the WebSocket pump.
- Give remote process termination its own bounded request so an already-aborted execution signal cannot cancel the cleanup request.
- Added regression coverage for blocked output consumers and abort-triggered remote termination.

## Sprites Node WebSocket transport (2026-12-23)

- Added Undici as a direct runtime dependency and implemented a Node-only WebSocket factory that sends the required Bearer and API-version handshake headers.
- Subscribes to socket events before the upgrade promise resolves so the initial `session_info` frame cannot be missed.
- Added preflight checks for Sprite access and remote exec-session existence before opening or reattaching a socket.
- Added tests for the Node factory, upgrade ordering, preflight, URL construction, error classification, and cancellation behavior.
- No live Sprites resource or customer workload has been created; Eve provider integration and live verification remain outstanding.

## Sprites authenticated WebSocket connector (2026-12-23)

- Added a versioned Sprites 2 WebSocket connector for new exec sessions and reattachment by durable session ID/output offset.
- Added bearer-authenticated handshake headers through an injected server-side WebSocket factory, raw message event adaptation, provider error classification, and remote process termination.
- Added tests for request construction, reattachment offsets, authorization/not-found mapping, and idempotent cancellation of missing sessions.
- Environment values are rejected from WebSocket URL query parameters by default because query strings may be logged; explicit opt-in is required.
- The low-level WebSocket transport and Eve provider wiring remain outstanding. No Sprites resources or credentials were provisioned.

## Sprites durable exec registry repository (2026-12-23)

- Added `src/db/sprites-exec-registry.ts`, a tenant/session/process-scoped SQL repository for idempotent process creation, remote session persistence, attachment leases, version fencing, monotonic output offsets, and terminal transitions.
- Added explicit handling for failures/cancellation before the remote exec session is established and idempotent replay of identical terminal events.
- Added mocked repository tests covering identity binding, CAS transitions, attachment claim races, stale-worker fencing, output offset progression, and terminal behavior. Live PostgreSQL concurrency and migration tests remain outstanding.
- The repository is not connected to Eve or a live Sprites resource. Migration `0004_sprites_exec_registry` remains unapplied to Neon; no Fly account, token, Sprite, or workload has been created.

# Changelog

## 2026-12-23: Sprites durable exec registry groundwork
- Added a tenant-scoped metadata migration for remote Sprites exec process identity, lifecycle, output offsets, versioning, and expiring attach leases.
- Added the registry transaction contract covering fenced claims, atomic offset advancement, terminal transitions, and the provider's bounded recovery window.
- No command text, environment values, process output, credentials, or customer files are stored in the registry.
- Migration is committed but not applied; no Fly resources were provisioned and the Eve provider is not wired.

## 2026-12-23: Polished ceramic spacecraft finish
- Extended the polished material treatment to native Android cards, selection states, chat messages, and approval controls using subtle elevation, cool silver borders, and softer rounded surfaces.
- Refined the existing white-and-silver theme with pearl-white surface gradients, subtle specular highlights, soft inset bevels, and low-contrast graphite shadows.
- Standardized the global light palette so secondary and less-common controls inherit the same cool-gray material system.
- Kept the treatment restrained: no neon glow, heavy outlines, or changes to application behavior.
- Verification pending CI and refreshed Preview.

## 2026-12-23: fixed sign-in viewport
- Locked the sign-in and account-creation surface to the visible viewport with safe-area-aware spacing and disabled document scrolling/overscroll.
- Added compact-height spacing adjustments so the card remains composed on shorter screens without introducing an inner scroll area.
- Authentication behavior is unchanged.
- Verification pending CI and refreshed Preview.


## 2026-12-23: White-and-silver spacecraft visual system
- Replaced the dark/green web palette with a predominantly white ceramic-surface and cool-gray trim system, subtle brushed-metal borders, graphite typography, and restrained slate-blue controls.
- Applied the same light spacecraft palette to the native Android sign-in, organization/workspace selection, agent chat, and approval/question surfaces.
- Kept layout, authentication, session, workspace, and interaction behavior unchanged; this is a presentation-only change.
- Verification pending CI and a refreshed Preview deployment.


## 2026-12-22: Android-first and Vercel-independent architecture proposal
- Added ADR-0003 proposing an Expo + React Native Android client with native UI, secure JWT-based API access, GitHub Actions APK builds, and a Vercel-independent backend/runtime.
- Recorded compatibility gates for Neon Managed Better Auth mobile token retrieval, refresh, and deep links; the existing app APIs currently authenticate with Bearer JWTs.
- Identified Render as a backend-hosting candidate and Daytona as an alternate execution-provider candidate. Neither has been provisioned or approved.
- Added replacement of Vercel AI Gateway as an explicit full-exit requirement; no provider credentials or paid model services were configured.
- No application code, infrastructure, database, credentials, signing keys, deployment, or production state changed.

## Unreleased
- Added a platform-neutral Eve client transport for the planned Android app. It resolves a fresh Bearer JWT per request, propagates selected tenant/workspace headers, accepts an injected streaming fetch, rejects insecure remote URLs, and fails closed without a token. Unit tests, typecheck, database checks, Next.js build, and Eve/Nitro build passed in CI. This does not yet prove Neon mobile session persistence or an Android device build.
- Verified from Eve's current deployment docs that `withEve` supports a self-hosted Next.js production server (`eve build`, `next build`, `next start`) and that the Postgres Workflow world is the durable self-hosted option. Updated the proposed hosting topology to use one Next.js Node service with Postgres-backed workflow state; no provider or hosting resources were provisioned.
- Reordered CI to build Eve before Next.js and added a production-mode self-hosted smoke test. The test starts `next start` and successfully reaches `/eve/v1/health` through the Next.js server. This verifies process wiring only; Postgres workflow durability and restart recovery are still untested.
- Added a deterministic bounded gzip snapshot envelope with canonical manifest, per-file digests, trusted baseline provenance, case-collision/path validation, and bounded decompression. Added a Postgres-backed snapshot intent/commit lifecycle and an idempotent storage saga that checks existing content-addressed objects, verifies downloaded bytes, and marks uncertain side effects for reconciliation.
- Added the always-approval-gated `checkpoint_workspace` tool. It snapshots only registered UTF-8 text files for the authenticated repository, refuses sensitive paths and high-confidence credential patterns, verifies source provenance, and commits the latest-checkpoint pointer only after remote archive verification. Restore and automatic crash recovery are not implemented yet. CI passed 424 tests across 55 files, SQL migration checks, typecheck, and the application build; the live Preview migration and S3 upload test remain pending.
- Applied migration `0003_workspace_snapshots` to the isolated Neon Preview branch and verified its SHA-256 checksum (`9e2db2717fe618d16610e40734b33de171aca9a7bac0d80070a599b0f2d0c399`), snapshot table, latest-checkpoint column, foreign key, and indexes. The Neon primary/production branch remains unchanged.
- Added a bounded, server-only Neon S3 adapter with branch/region validation, SigV4 request signing, immutable tenant/workspace key validation, 25 MB archive limits, cancellation propagation, and SHA-256 verification on upload/download. A Preview-only least-privilege storage credential is stored in encrypted Vercel environment variables; the bucket remains empty pending live hosted verification.
- Enabled Neon Object Storage on the isolated Preview branch and created a private `engineering-workspaces` bucket. The bucket is within the Free plan's 5 GB project allowance. A branch-scoped `storage:read`/`storage:write` credential expires 2027-03-22 and is restricted to the `feat/product-app` Preview environment; no production branch or bucket was modified.
- Added proposed ADR-0002 for execution-provider portability. Daytona is the leading alternate adapter candidate, Fly Machines the self-managed option, and E2B a managed-sandbox comparison; no external provider has been provisioned or selected for production.
- Introduced a provider-neutral isolated execution contract. Test execution, npm artifact-bundle creation, and snapshot-backed offline installation now obtain disposable sandboxes through a single adapter boundary. Vercel Sandbox remains the only enabled provider; unknown provider selections fail closed. Added contract tests for creation, snapshot restore, delegation, and fail-closed selection. No workload migration or second provider is claimed.
- Added authenticated tenant API route tests for organization listing, owner creation, idempotency, first-personal-tenant bootstrap, same-origin enforcement, malformed requests, and oversized request bodies. CI now runs 389 tests across 50 files.
- Disabled automatic Vercel Git deployments in `vercel.json`; Preview deployments are now deliberately requested after verification to preserve the free deployment quota.
- Reconciled the concurrency, architecture, known-issues, and roadmap documentation with the implemented tenant auth, durable workspace operation leases, snapshot row locks, and remaining release gates.
- Added named organization creation to the dashboard. The authenticated tenant API creates the organization and owner membership atomically, requires a stable idempotency key, and returns the user's refreshed organization list.
- Added durable cross-session workspace revisions: successful and failed workspace operations increment `app.workspaces.revision`; the revision tool returns both local and durable values. Approved test/install tools verify the approved durable revision and hold a shared workspace-row lock while collecting immutable snapshots, so fenced writers cannot modify the workspace mid-collection.
- Wired durable operation-ledger claims into sandbox workspace file writes, GitHub staging, and approval-gated workspace checkpoints. The tools require the registered user-owned Eve session, derive stable idempotency keys from the Eve call ID and payload hash, acquire and renew a fenced workspace lease, and persist successful results. Test/install snapshot collection uses a shared database row lock; interrupted checkpoint operations still need automated reconciliation.
- Added per-user model preferences backed by Neon Postgres, a same-origin authenticated preference API, a browser model selector for new sessions, and Eve dynamic model routing. The server only accepts the live-verified AI Gateway allowlist: GPT-5.4 Mini, GPT-5.5, and Claude Sonnet 5.5.
- Applied migration `0002_user_model_preferences.sql` to the isolated Preview branch and verified the `app.user_preferences` table and its SHA-256 checksum. The production branch was not modified.
- Created an isolated Neon `engineering-director-preview` branch (`br-morning-bar-bm4iwmge`) from the primary branch, applied and verified the initial application schema there only, and recorded the migration checksum. The primary/production branch was not modified.
- Added branch-specific Preview environment variables for the database, Neon Managed Better Auth base/JWKS URLs, client URL, and a dedicated cookie-signing secret; restricted them to `feat/product-app`. Added the exact stable feature-branch Preview origin to the Preview branch's Neon Auth trusted origins.
- Integrated the exact pinned npm CLI archive into approved dependency bundle acquisition and offline installation, including separate toolchain provenance, isolated archive preflight, safe extraction, and exact-version invocation. CI run #51160877655 passed: 373 tests across 49 files, PostgreSQL migration checks, TypeScript typecheck, and production Next.js/Eve build.
- Added a Next.js customer-facing application shell with Neon Managed Better Auth sign-up/sign-in, same-origin auth proxy, authenticated tenant/workspace APIs, repository workspace selection, and an Eve chat interface with session persistence and approval prompts. Live browser/hosted verification remains pending.
- Strengthened Neon JWT verification to require EdDSA and the exact issuer and audience derived from the configured HTTPS Managed Better Auth base URL; added wrong-issuer regression coverage.
- Configured the Engineering Director AI Gateway project budget at $10/month, with BYOK usage included and 50/75/100% alerts. Current spend is $0. A live model test is blocked until Vercel has a payment card on file to activate free AI Gateway credits; no charge was incurred.
- Added a verified tenant-selection helper and authenticated workspace listing/creation routes. Browser-provided tenant IDs are only selection hints and must match the verified user's active membership.
- Integrated bounded npm CLI metadata resolution, trusted archive acquisition, manual safe extraction, and the extraction runtime into the immutable bundle manifest and offline installer. The exact CLI archive is separately hash-bound and invoked inside the isolated installer microVM; real hosted archive preflight remains unverified.
- Added `create_workspace`, an authenticated tenant-scoped Eve tool for idempotent GitHub workspace creation. AuthFn automatically selects the only active workspace and requires explicit selection when several exist; `register_current_session` persists the verified session-to-workspace binding before repository operations.
- Added an idempotent tenant-scoped Eve session registry and `register_current_session` tool. It verifies the selected active workspace and binds the Eve session to the verified tenant principal; it never accepts identity or workspace IDs from model input.

- Added a tenant-scoped workspace provisioning service with canonical GitHub repository normalization, viewer-role denial, idempotent request reservations, workspace audit events, and fail-closed incomplete-reservation handling. The service is now exposed through authenticated tenant-scoped workspace APIs and the customer-facing repository picker.

- Added idempotent first-tenant bootstrap to the Neon AuthFn: the first authenticated request creates a Personal workspace tenant and owner membership atomically; a single existing membership is auto-selected and multi-tenant users must select explicitly.

- Confirmed the Neon Marketplace resource is connected to the Engineering Director Vercel project. Database and Managed Better Auth environment-variable names/targets are present for Preview and Production; secret values were not read.
- Added a guarded standalone migration runner. It defaults to dry run, rejects Production and pooled endpoints, requires an explicit non-production target and a separate branch-verification acknowledgement, serializes migrations with a PostgreSQL advisory lock, and records SHA-256 migration checksums. It is not part of application startup or deployment and has not been run against Neon.
- Added migration-runner tests for dry-run behavior, production/pooled-endpoint rejection, checksum mismatch, unknown migrations, advisory-lock cleanup, and failed migrations. CI now exercises the dry-run command without opening a database connection.
- Added an initiating-user check to operation lease renewal and completion so another member of the same tenant cannot finalize an operation by presenting its ID and fencing token.
- Added the transactional operation lifecycle coverage and documented that the claim/renew/complete primitives remain unconnected to workspace mutation tools.
- Committed `pnpm-lock.yaml`; CI now uses frozen-lockfile installation. Feature-branch CI was adjusted to avoid duplicate push and pull-request runs for the same stacked feature branch.
- CI run #1197 on commit `7d268cd` passed: dependency installation, PostgreSQL 17 migration tests, migration-command dry run, TypeScript typecheck, unit tests, and Eve build.

- Pinned the package Node engine to `24.x` after the first hosted preview showed that `>=24` allowed Nitro/Vercel to select Node 26 despite the project setting. The updated feature-branch preview now builds with `nodejs24.x`; CI also passed on the pinning commit.
- Created and linked the `engineering-director` Vercel project to the GitHub repository in the `KungFuDrew` team. The project-creation action unexpectedly produced a production-target deployment of the existing `main` baseline, which reached READY before cancellation was possible. No feature branch was merged or deployed. Future production releases remain approval-gated.
- Updated the identity/storage ADR and architecture overview to record the actual Vercel project state and distinguish project creation from Neon/identity provisioning.
- Corrected the Better Auth routing boundary against current Eve docs: custom channels define their own app URL paths and must not occupy the framework-owned `/eve/v1/*` namespace. On Vercel, custom endpoints outside generated Eve transport paths require explicit service routing. The proposed default now hosts Better Auth's catch-all handler on a dedicated web/API service while Eve's `AuthFn` independently verifies its sessions and tenant membership; integration tests must prove cookies, origin checks, callbacks, and principal mapping.
- Added docs/ADR-0001-IDENTITY-AND-STORAGE.md proposing Neon Postgres via Vercel Marketplace and Better Auth as the initial identity/transactional-storage pairing. Recorded the required interactive-transaction driver, Eve custom AuthFn integration, tenant-scoped principal mapping, and provisioning/release gates. No database or identity provider has been provisioned.
- Corrected the multi-tenant security design to use Eve's existing built-in session-member enforcement. Customer identity must map to a tenant-scoped Eve principal; custom workspace/resource queries still require explicit tenant ownership checks.
- Added `docs/CONCURRENCY_AND_IDEMPOTENCY.md` defining the failure model and required durable architecture for tenant identity, transactional operation records, serialized workspace writers, fencing, immutable execution snapshots, idempotent sandbox/bundle operations, atomic quotas, audit events, and hosted fault-injection tests. This records a design and release gate; no database or identity provider was provisioned.
- Pin Eve to 1.24.0 and its AI SDK peer to the published 7.1.15 release. This prevents pnpm from auto-resolving the peer range to an unavailable `ai@7.1.18` tarball observed in CI.
- Added a fixed-host, GET-only GitHub adapter for repository metadata, directory listings, and bounded UTF-8 file reads.
- Added Eve tools for read-only repository inspection, directory exploration, and file reading.
- Enabled unauthenticated public-repository inspection; retained optional fine-grained read-only token support for private repositories and higher API rate limits.
- Defined the Phase 3 controlled-execution contract using Eve's native per-session sandbox API, deny-all network policy, no credentials in the sandbox, scoped workspace paths, and human-reviewed diffs.
- Added Eve sandbox configuration with one-vCPU Vercel resources and deny-all network policy; local development uses constrained just-bash.
- Added scoped workspace file read/write tools, path/content validation, immutable-commit GitHub file staging, trusted session-state baseline metadata, and bounded unified diff review.
- Added fail-closed aggregate workspace checks (20 MB / 400 files) for workspace writes and repository staging.
- Added static JavaScript, TypeScript, and JSON syntax validation for staged workspace files; no repository code is executed.
- Removed the hosted Node test runner after a security audit found that untrusted tests shared a filesystem with baseline files and sibling repository workspaces. Project-code execution is disabled until a separate per-repository sandbox provides filesystem isolation.
- Moved original-file baseline metadata into trusted Eve session state. Diff review now re-fetches original content at the recorded immutable commit SHA and verifies its digest; baseline contents are no longer stored in the executable workspace.
- Added a trusted workspace file index for staged and newly created files, with explicit baseline provenance; new files can now be reviewed as diffs against an empty baseline.
- Replaced the removed shared-session test runner with a fixed dependency-free Node test runner in a fresh disposable Vercel microVM per invocation. It transfers only tracked files from the selected repository, blocks known credential paths and dependency-bearing manifests, denies network access, passes no credentials, applies 1 vCPU/2 GB memory and a 30-second command timeout, caps each output stream at 16 KB, and deletes the VM after execution.
- Added read-only Node dependency manifest analysis for staged package metadata, package manager/lockfile consistency, dependency declarations, Node engine requirements, and install lifecycle script detection. No install or script execution is performed. It does not run package scripts or install dependencies.
- Added read-only npm lockfile v2/v3 analysis for package counts, tarball source origins (including non-default registry ports), integrity metadata encoding and algorithm-specific digest length, SHA-1-only effective integrity, local links, and install-script flags. The lockfile analyzer itself performs no downloads, artifact-byte verification, installs, or code execution.
- Added a pure npm artifact SRI verifier for supplied bytes, strongest-algorithm selection, constant-time digest comparison, weak SHA-1 reporting, and a 50 MiB secondary size guard.
- Added an internal single-artifact npm downloader primitive. It pins the public npm registry origin, rejects redirects, streams under a 50 MiB cap, enforces a 30-second abortable timeout, and verifies SRI before returning bytes. It is not exposed as an agent tool and does not transfer or install packages.
- Added a pure npm lockfile artifact selector for exact v2/v3 package entries. It validates package-key structure, package metadata, the fixed registry origin, and strong SRI metadata without performing network access.
- Added an internal npm artifact broker that fetches package-lock.json at an immutable Git commit, derives package URL and SRI metadata from the selected entry, downloads through the fixed-origin verifier, checks source provenance and lockfile size, and independently verifies returned bytes. It is not exposed as an agent tool and does not write to the sandbox.
- Added a read-only npm dependency planning tool that validates package.json and package-lock.json from one immutable commit, exact npm patch version pinning, fixed registry origins, strong SRI metadata syntax/algorithm/length, no local links, and a 100-package cap. It does not verify artifact bytes. It returns a repository/commit-bound plan ID consumed by the separate always-approval-gated acquisition tool.
- Added a disposable npm lockfile v3 transformer that maps every package entry to a SHA-256-derived local tarball path while preserving SRI metadata. Added a no-network integration test for `npm ci --offline --ignore-scripts`, including proof that package `postinstall` does not run. The transformer is used only by the always-approval-gated offline installer; it does not acquire artifacts itself.
- Added bounded npm tarball preflight using `tar@8.1.12` with no extraction: gzip expansion and archive-size limits, entry/file-count and path-depth bounds, package-root validation, duplicate/case-collision detection, and rejection of symlinks, hard links, special files, traversal, malformed archives, and package identity metadata that is missing or invalid.
- Added an internal transactional npm v3 dependency-bundle coordinator and Vercel Sandbox snapshot adapter. The adapter creates a fresh deny-network microVM, stages verified tarballs, runs archive preflight without extraction, records package metadata, and commits the bundle as an immutable snapshot.
- Added separate agent-facing `acquire_npm_dependency_bundle` and `install_npm_dependencies` tools. Both use an always-required human approval prompt and session-scoped state to bind calls to the exact source plan and verified bundle. The installer reads only registered working files, verifies artifact hashes, installs offline with lifecycle scripts disabled, and runs only the fixed Node test command. Live hosted approval/microVM verification and exact npm toolchain provisioning remain open.
- Added fresh human approval to the dependency-free `run_node_tests` tool, so all project-code execution paths require per-call approval. Added explicit command timeouts for runtime checks, artifact hashing, archive preflight, npm installation, and Node tests.
- Bound both project test execution tools to a trusted per-repository workspace revision. Workspace edits and GitHub staging mark mutations in progress; approval and execution reject stale/unstable revisions, and execution rechecks after collecting the complete in-memory file snapshot. Added a read-only revision inspection tool and unit tests for overlapping mutations and invalidation.
- Stop the temporary deny-network npm bundle-builder microVM immediately after its immutable snapshot is committed, rather than leaving it running until the session timeout.
- Reject npm bundle commits when cancellation arrives during snapshot creation; check cancellation immediately before and after the asynchronous snapshot operation, with a regression test for the race. Sandbox shutdown is also idempotent, preventing duplicate stop requests when cancellation and rollback overlap.
- Propagate cancellation through npm bundle acquisition itself: sandbox creation, directory setup, artifact/manifest writes, archive-preflight command and output collection, and snapshot creation now receive the abort signal. Added regression coverage for signal forwarding. Make dependency-enabled installation sandbox shutdown idempotent across cancellation and final cleanup. Propagate abort checks through bounded verification/install/test commands, and preserve cancellation as a cancellation result rather than misreporting it as an invalid bundle. Abort checks also run after asynchronous bundle reads and workspace writes. Forward the abort signal into Vercel sandbox creation and every bounded command so cancellation can interrupt the underlying operation, not merely be detected after it returns. Forward it through sandbox file reads and writes as well.

## Phase 1
- Established private repository baseline and recovery anchor.
- Added Eve-based agent foundation with default tools disabled.
- Added deterministic action classification with fail-closed validation.
- Added GitHub repository target validation and structured project planning.
- Added architect and independent QA reviewer agent definitions.
- Added engineering workflow, approval policy, security model, and project documentation.
- Added GitHub Actions CI for typecheck, unit tests, and Eve build.
- Verified Phase 1 CI successfully on the feature branch.

## Infrastructure update
- Connected the Neon Marketplace Free plan to the Engineering Director Vercel project. Verified that database connection variables and Neon Managed Better Auth URL/JWKS variables are present for Preview and Production without reading secret values. Updated the identity ADR and roadmap: use Neon-managed Better Auth rather than deploying a second auth server. Application database access, JWT verification, and tenant authorization remain unimplemented.

## Application database foundation
- Added the first PostgreSQL migration for tenant membership, tenant-scoped workspaces and sessions, approvals, idempotent operation records, quota reservations, and bounded audit events. The migration deliberately leaves Neon Managed Better Auth's provider-owned `neon_auth` schema untouched. Added static schema-contract tests. The migration has not been applied to Neon and no database adapter or live transaction tests are claimed.

## Neon transaction boundary
- Added a request-scoped Neon Pool transaction runner using interactive WebSocket transactions, serializable isolation, bounded statement/lock timeouts, rollback handling, and pool cleanup. It uses only `DATABASE_URL`, does not retain clients across Eve workflow steps, and is not yet verified against the live Neon database. Added unit tests for configuration, commit/rollback, connection failure, and cleanup behavior.

## Tenant membership query
- Added a parameterized tenant membership lookup that returns authorization only when both the membership and tenant are active. It validates tenant/user identifiers and fails closed on unexpected role or mismatched rows. It must be called inside the same transaction as protected database work; it is not yet wired into Eve AuthFn or customer traffic.

## Verification update
- GitHub Actions run #1121 on commit `3e783d5` passed dependency installation with the committed frozen lockfile, PostgreSQL 17 migration/integration checks, TypeScript typecheck, unit tests, and the Eve agent build.

## Fenced operation lifecycle
- Added transaction-scoped workspace operation claim, lease renewal, and completion functions. Claims lock active tenant membership, workspace, and approval rows; bind idempotency keys to payload, actor, session, kind, and approval; allocate monotonic fencing tokens; and quarantine expired leases. Renewal refuses expired leases. Completion requires the active fencing token and atomically finalizes the operation, releases the workspace, finalizes quota reservations, and writes an audit event. Unit tests cover replay, stale fences, renewal, completion, and quarantine. The primitives are not yet connected to workspace mutation tools or live Neon.
- GitHub Actions run #1163 passed frozen dependency installation, PostgreSQL 17 schema/integration checks, TypeScript typecheck, unit tests, and Eve build.

## Integrated Preview verification
- CI run #1822 / workflow #51174384354 passed PostgreSQL migration/schema checks, migration dry-run safety, TypeScript typecheck, 424 tests across 55 files, and the Next.js/Eve build on commit `8eda1f59419c61ed64ad5b8d9d2d0f09d979ed6a`.
- Created a protected Vercel Preview from that exact commit after resolving the previous deployment-quota blocker. The Next.js app and Eve/Nitro server both built successfully.
- Live unauthenticated smoke checks: homepage returned HTTP 200; Neon auth session endpoint returned HTTP 200 with no session; tenant, workspace, and model-preference APIs returned HTTP 401 as expected.
- Browser sign-up/sign-in, authenticated JWT-to-Eve session startup, human approval click-through, and live model invocation remain unverified. No production deployment, merge, or production database migration occurred.


## Approval-gated workspace checkpoint restore (2026-12-22)
- Added `get_workspace_checkpoint` for tenant-scoped latest-checkpoint metadata and a server-side load/verify path for committed archives.
- Added `restore_workspace_checkpoint`, requiring Eve human approval and limiting the first increment to an empty session workspace. It binds the request to the selected repository, checkpoint ID, checkpoint revision, session revision, and durable workspace revision; verifies the committed archive and manifest; rejects sensitive paths and high-confidence secrets; checks workspace capacity; writes files with read-back verification; restores trusted baseline metadata; and finalizes a fenced `workspace_restore` operation.
- Restore does not publish to GitHub or overwrite existing files. Non-empty restore, a durable pre-restore safety checkpoint, rollback after partial writes, interrupted-operation reconciliation, unquarantine, and orphan-object cleanup remain unimplemented.
- Dedicated restore-tool unit tests cover the approval gate, checkpoint identity, empty-workspace requirement, write/read-back behavior, and failure handling. CI run #1914 passed all 435 tests across 56 files plus the Next.js and Eve/Nitro builds. Live hosted approval, Neon Object Storage upload/download, and end-to-end restore have not been verified.
## Neon Object Storage SigV4 correction (2026-12-22)
- Diagnosed the Preview S3 `SignatureDoesNotMatch` response to a malformed SigV4 canonical request: the canonical-header block omitted its required trailing newline.
- Corrected canonical-header construction and updated the deterministic signature regression vector. This is a code-level correction; live S3 upload/download remains unverified.
- Rotated the isolated Preview branch's least-privilege storage credential and updated both sensitive Vercel Preview environment variables without exposing either secret.
- GitHub Actions run #1938 passed on commit `b8ddfb9`: PostgreSQL schema/migration checks, TypeScript typecheck, all 437 tests across 56 files, and both Next.js and Eve/Nitro production builds.
- A replacement Preview deployment was blocked by Vercel's HTTP 402 free-tier limit of 100 deployments per day. No billing or plan changes were made; deployment must wait for quota reset.


## Documentation state reconciliation (2026-12-22)

- Updated the checkpoint restore design to distinguish the implemented empty-workspace restore from the still-unimplemented safety checkpoint, non-empty replacement, rollback, and interrupted-operation recovery work.
- Refreshed the technical-debt register to remove obsolete claims that the application UI, initial Neon schema, or all project execution are absent. Remaining hosted-verification and durable-recovery gaps are explicit.
- Updated release gates and roadmap evidence to identify the current feature-branch head, successful CI runs #1940/#1941, the older deployed Preview revision, and the unresolved Vercel Hobby deployment quota.
- No application code, database state, credentials, deployment settings, or production resources were changed by this documentation pass.

## Postgres Workflow world integration checkpoint (2026-12-22)

- Added the exact `@workflow/world-postgres@5.8.1` dependency and generated the pnpm lockfile in the repository's Node 24 / pnpm 10 CI environment. The generated lockfile was committed to the feature branch; no manual lockfile editing was used.
- Updated `agent/agent.ts` to select the Postgres world through `experimental.workflow.world` only when `WORKFLOW_TARGET_WORLD=@workflow/world-postgres` is explicitly configured. The default/Vercel selection remains unchanged when the variable is absent.
- CI now runs the pinned package's `pnpm exec bootstrap` against its isolated PostgreSQL 17 service, builds Eve with the Postgres world selected, generates a fresh 32-byte test encryption key, and starts the self-hosted Next.js/Eve process with encrypted Postgres storage.
- GitHub Actions run `51194005369` on commit `b3bfc35` passed PostgreSQL World bootstrap, application schema/migration checks, TypeScript, unit tests, Eve/Nitro build, Next.js production build, encrypted runtime startup, and the Eve health smoke test.
- A follow-up CI run on commit `98ee236` passed the same checks and the new `pnpm eval:offline` test. The eval invokes the CI-only `workflow_probe` tool, executes two recorded workflow steps separated by a persisted sleep, and verifies completion against the Postgres world without a paid model call.
- Added `.env.example` guidance for the self-hosted Postgres world and conservative connection sizing. CI uses 2 workers / 4 connections; the initial single-instance production recommendation is 4 workers / 6 connections.
- This verifies initial integration and startup only. A real Eve session/approval/stream has not yet been written to Postgres and recovered after a process restart; callback, schedule, multi-replica, and production route-protection tests remain release gates.
- Production encryption keys, Neon connection strings, external hosting, and proxy rules have not been provisioned or changed. CI uses an ephemeral test-only key and an isolated disposable database.

## Postgres Workflow process-restart recovery checkpoint (2026-12-22)

- Added a CI-only restart eval that starts an unfinished Workflow run, waits for its persisted start signal, terminates the entire Eve development process group, and starts a fresh Eve process against the same PostgreSQL service. The probe's signal path is passed explicitly in the workflow input so the durable step does not depend on process environment propagation.
- GitHub Actions push run #51200491297 and PR run #51200499308 passed on commit `0af0538`: PostgreSQL schema/migration checks, TypeScript, unit tests, Eve/Nitro and Next.js production builds, self-hosted `/eve/v1/health` smoke test, ordinary Postgres Workflow eval, and forced-process-restart recovery eval.
- The restart eval reports one passed test and all three gates passed after the fresh Eve process starts. This verifies recovery of one deterministic in-flight Workflow run on the Postgres world. It does not verify customer session/approval/stream persistence, callbacks, schedules, graceful shutdown, production ingress security, or multi-replica behavior.
- Added GitHub Actions masking for the generated test encryption key and CI-only bearer token. No production keys, external hosting, OAuth settings, or paid resources were created or changed.
- Hardened the self-hosted smoke test to POST to `/.well-known/workflow/v1/flow` through the public Next.js origin and require HTTP 404. The latest PR CI run #51201448476 passed this check, confirming the internal queue-delivery route is not exposed by the tested `withEve` proxy configuration.

## Host-neutral Eve channel authentication checkpoint (2026-12-22)

- Web and native application clients use Neon Bearer JWTs, and the self-hosted `withEve` proxy forwards those headers to the local Eve service. The Vercel output-service route has a platform-level OIDC caller, so `vercelOidc()` is retained only when `VERCEL=1`; the self-hosted runtime does not enable it.
- Remove the legacy OIDC path after Vercel output routing is retired. Do not add host-neutral service authentication unless a real server-to-server caller exists in the target self-hosted topology. The remaining Vercel runtime dependencies are the sandbox provider and AI Gateway; this does not complete the Vercel exit.


## Preview OAuth hosting checkpoint (2026-12-22)

- Added a separate Next.js OAuth pages application with sign-in/sign-up, explicit consent, and a native authorization-code callback bridge. It uses the same supported Neon Next adapter and same-origin auth route as the main app.
- Added production server integration checks for the three routes, no-store behavior, and anti-framing/no-referrer/noindex security headers. The earlier static-file test correctly failed because the app contains a server-side auth route; it was replaced with a production Next.js server test. The latest CI run is pending.
- Created a free Render Preview web service in Ohio using a Render Blueprint. Render generates the private cookie-signing secret. The app is live at https://engineering-director-oauth-preview-xgbj.onrender.com.
- Added that exact HTTPS origin to the isolated Neon Preview branch's trusted origins and configured its OAuth login and consent page URLs. The provider was subsequently enabled on Preview only, a public PKCE client was registered against a temporary test resource, and the live token profile was verified in CI run `51208537700`. See the later Preview OAuth contract-test entries for the observed claims and strict backend verifier.
- Suspended the first, incorrectly configured static-server attempt after the corrected Next.js service went live. No paid hosting, custom domain, production deployment, or Production Neon Auth setting was changed.


## Full Preview OAuth and durable workflow CI checkpoint (2026-12-22)

- CI run #51205906326 passed on commit `d0e819607eaa29f465880803a801755eb098a560`.
- Verified production Next.js OAuth sign-in, consent, and callback routes, including CSP anti-framing, no-referrer, noindex, and no-store response headers.
- Re-verified PostgreSQL schema and migration checks, typecheck, unit tests, Eve/Nitro and Next.js builds, self-hosted Eve health, ordinary durable Workflow eval, and forced Eve process-restart recovery against the same PostgreSQL database.
- The forced-restart test now passes on this latest PR head. This remains a deterministic CI proof for an in-flight Workflow run, not proof of real user session/approval/stream persistence or multi-replica production behavior.


## Preview OAuth provider contract-test setup (2026-12-22)

- Enabled the Neon OAuth Provider only on the isolated Preview branch, with the hosted sign-in and consent pages.
- Registered one public client, `Engineering Director Android (Preview)`, using Authorization Code + PKCE and the hosted HTTPS callback bridge.
- Linked the client to the temporary, non-resolving test resource `https://api.engineering-director.test`. This is not the final API audience and must not be used in a release.
- The live contract probe passed in GitHub Actions run `51208537700`: a disposable Preview account was created, the Managed Auth session JWT and OAuth access token were verified against Neon JWKS, and cross-profile rejection passed. The disposable account was then deleted.
- Confirmed claims: session JWT `iss` and `aud` are the Neon Auth origin; OAuth access token `iss` is the full `/neondb/auth` URL, `typ` is `at+jwt`, `aud` contains the requested resource and the OAuth userinfo endpoint, and `client_id` is the registered public client.
- Added separate backend verification for session JWTs and OAuth access tokens. OAuth tokens require EdDSA, `typ: at+jwt`, exact issuer, configured resource audience, expiry, bounded subject, and an allowlisted client ID. Existing tenant-membership authorization remains in force.


## Native Android client scaffold (2026-12-23)

- Added an isolated Expo SDK 58 / React Native 0.88 native Android app under `apps/android`, with a separate npm lockfile generated by CI.
- Connected the app shell to the shared native Neon OAuth PKCE/refresh client, Android SecureStore, organization/workspace APIs, and the authenticated Eve health endpoint.
- Added an Android CI workflow to verify Expo compatibility, typecheck, bundle the app, prebuild Android, assemble a debug APK, and publish the APK as a short-lived workflow artifact.
- Verified Expo package compatibility, TypeScript, and Metro Android bundle export in bootstrap CI run `51212191443`. The Gradle APK build and physical-device authentication test have not yet passed.
- The Preview callback still uses the custom `engineeringdirector://oauth/callback` scheme. A verified HTTPS Android App Link and release signing fingerprint are mandatory before public release; no release signing key has been generated or stored.

## Native Android debug APK and platform verification (2026-12-22)

- Android native CI run #51213048749 passed on commit `4ae5b1453f33a5427ed814cb3c04e453c46eb238`, including Expo dependency validation, TypeScript, Metro bundle export, native Android prebuild, Gradle `assembleDebug`, and artifact upload.
- Published the 48,884,530-byte `engineering-director-android-debug` workflow artifact. GitHub artifact SHA-256: `8277a477918b4066f86a6fdecdba9295cab9bc65db3b2112c98b2c0614ffda0f`. Retention expires 2027-01-06.
- Main platform CI run #51213048863 passed on the same commit, including PostgreSQL schema/migrations, typecheck, unit tests, Eve/Nitro and Next.js builds, OAuth-pages production-server test, self-hosted health/internal-route checks, durable Workflow eval, and forced-process-restart recovery.
- Updated draft PR #29 to record the verified artifact, test runs, and remaining release gates.
- Physical-device installation, real native sign-in/refresh, and live agent streaming remain unverified. The artifact is a debug build, not a release APK.

## Native Android agent workspace implementation started (2026-12-22)

- Added `apps/android/AgentWorkspace.tsx`, a native conversation interface built on the pinned Eve Client SDK.
- The workspace creates durable sessions, sends follow-up turns, renders streamed reply deltas and completed reply parts, and shows tool/task/interaction activity.
- Active session identity is stored in Android SecureStore. On reopen, the app attaches to the durable session and hydrates the transcript from an Eve snapshot rather than treating local storage as the transcript source of truth.
- Added a cooperative stop action for the active Eve session.
- Connected the workspace to the selected tenant and workspace scope in the Android app shell.
- CI verification is in progress: main CI run #51252317558 and Android native CI run #51252317736.
- Approval/question decisions, session history, and physical-device live verification remain open.


## Sprites exec process adapter increment (2026-12-23)

- Added an injected process coordinator for Sprites 2 detached WebSocket exec sessions.
- The adapter creates a tenant-scoped idempotency record before remote spawn, persists the remote session ID before returning the process handle, and uses database attachment leases and fencing versions to prevent stale workers from mutating process state.
- Added raw stdout/stderr byte streams, combined output-offset persistence, transient reconnect using the remote session ID and committed offset, stdin EOF handling, and a remote kill contract.
- Token expiry leaves the process record recoverable for another worker after the current lease expires. A lost reattach window is not treated as successful command completion and commands are never silently rerun.
- Added fake-socket tests for output bytes, exit persistence, transient reconnect, and duplicate-spawn refusal.
- Explicit limitation: output delivery is at-least-once across the narrow crash window between stream enqueue and database offset commit. Eve's current stream interface has no acknowledgement callback for exactly-once delivery.
- The authenticated WebSocket connector, file-transfer operations, Eve provider lifecycle, live Sprite proof, and Neon migration remain unimplemented/unapproved.


## Sprites 2 authenticated transport and workspace filesystem (2026-12-23)

- Added an authenticated Node/Undici WebSocket connector with explicit Sprites API versioning, access preflight, non-TTY detachable sessions, output-offset reattachment, bounded handshake waits, and remote kill requests.
- Model-authored commands are staged through the HTTPS file-write request body and launched through a fixed wrapper. Command text is no longer included in WebSocket URL query parameters. Environment forwarding remains disabled pending a dedicated secret-delivery design.
- Added workspace filesystem operations for binary reads, writes, and removal. Writes travel through exec stdin and are created as the sandbox user using a temporary file plus atomic rename, avoiding root-owned workspace files.
- Added lexical and remote realpath containment checks, symlink-escape rejection, file/batch size limits, and explicit recursive deletion behavior.
- Remaining work: WebSocket queue/backpressure limits, full fault injection, Eve provider lifecycle wiring, and live Sprite validation. These adapters are not yet connected to the production Eve runtime.
