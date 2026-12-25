# Release scope and current acceptance gates (2026-12-23)

This section supersedes older aspirational and historical checklist entries below when they conflict with the current release scope.

## Current verified checkpoint (2026-12-25)

This checkpoint supersedes older environment, migration, deployment, and release-readiness statements below where they conflict.

- Product identity is AutoDev. `engineering-director` remains the canonical repository/interim development identity until a coordinated compatibility-preserving migration. The intended operating model is a single operator; do not add elaborate end-user or administrator privilege systems without an approved requirement. Retain tenant/workspace isolation because it protects application data and execution resources.
- FWRC scope is frozen. Complete, test, harden, and document existing in-scope workflows; do not pull post-FWRC roadmap items into the release.
- PR #31 (`feat/android-native-client-final`) and PR #35 (`feat/preview-tenant-db-boundary`) remain open, draft, and unmerged.
- Platform CI [run 51741655199](https://github.com/lebowskism-beep/engineering-director/actions/runs/51741655199) is the last complete application-code pass on head `ab4639c1e6274fa752c058f9c7c7f9cd4d2bf773`. Current exact-head CI status is tracked separately; never transfer a passing result from one SHA to another.
- Neon Preview project `still-sun-84911556`, branch `preview/feat/android-native-client-final` (`br-soft-lab-bo3vkdfp`), has migrations 0001–0014 applied. A pre-migration recovery branch is retained. All 30 application tables have RLS enabled and FORCE RLS, 120 policies are installed, and application tables are owned by `ed_table_owner`.
- `ed_runtime_login` is a non-superuser, NOBYPASSRLS login inheriting only `ed_runtime`, with intended access across 29 application tables. `ed_worker_login` is a non-superuser, NOBYPASSRLS login inheriting only `ed_worker_runtime`, with SELECT/UPDATE access only to `app.sprites_exec_termination_outbox`. Neither login can access signing keys or assume owner roles.
- The active 32-byte signing key is installed in Preview as `preview-20261225-a`. Valid signed context was accepted and invalid signature denied. Five Vercel variables are scoped to Preview branch `feat/preview-tenant-db-boundary`; sensitive values were not read back or disclosed.
- Neon retains platform-managed `cloud_admin` ADMIN OPTION memberships from `engineering_director` to the two application logins with `SET OPTION=false`. The logins cannot assume administrative or owner roles; cleanup is constrained by the managed grantor.
- The private `engineering-workspaces` Preview bucket exists but is empty. Application upload/read-back/integrity/deletion and restore tests remain open.
- **No Vercel Preview deployment has been triggered.** Application startup under restricted credentials, live request authorization, worker execution, post-deployment health, browser/mobile E2E, and rollback are not accepted. Production remains untouched.
- Android debug APKs are not release-signed and have not been accepted on a physical device. App Link, physical-device lifecycle, private distribution, and release signing remain open.
- FWRC is **not achieved**. The ten-gate acceptance contract in `docs/FULLY-WORKING-RELEASE-CANDIDATE.md` is authoritative. Any blocked or unverified critical gate prevents FWRC designation.

### Approval boundaries

Explicit approval remains required for Preview deployment, Production changes/deployment, database mutations beyond the already approved Preview migrations, credential/environment changes, paid provider/resource use, destructive actions, and PR merge. The approvals for Preview migrations 0012–0014 and Preview credential/signing-key/environment provisioning do not authorize deployment, merge, or Production operations.


## Scope decisions
- Android distribution target is private and controlled, not public app-market publication. Google Play submission, store listing, and marketplace review are out of scope. Retain protected release signing, a verified Android App Link, physical-device acceptance, artifact integrity/provenance, and documented recipient/update/revocation procedures. See `docs/PRIVATE-ANDROID-DISTRIBUTION.md`.
- Local voice is experimental and optional. It is not a release requirement, and its absence must not block core product completion. Keep it isolated and off by default; retain or remove it based on maintainability and demonstrated value.
- Unreal Engine and Godot integrations are post-release work. Do not expand either integration in the current release.
- Screenshot upload and vision-assisted interpretation are an explicit pre-release requirement. Implement browser and Android attachment flows, secure tenant/workspace-scoped processing, a no-surprise-cost vision path, and end-to-end verification before declaring the platform finished. Requirements: `docs/SCREENSHOT_INPUT_REQUIREMENTS.md`.
- Do not add unrelated features while the current release is incomplete. Prioritize finishing, testing, hardening, and documenting existing core functionality.
- Windows, Linux, and Android are supported targets. Do not add macOS build, CI, packaging, or support work.
- The normal operating path must remain free. Paid hosting, providers, model usage, or resource tiers may be documented as optional upgrades only. No paid usage or provisioning without explicit approval for that specific cost.
- Preview/staging deployment requires separate explicit user approval, and must occur only after release gates pass, current free-tier quota/usage headroom is verified, and a rollback path is demonstrated. Production deployment remains gated on full release acceptance, a verified rollback path, and separate explicit production authorization. No paid upgrades, overages, billing changes, or paid provisioning without separate approval.

## Post-FWRC platform evolution

After the FWRC is formally accepted, use `docs/POST-FWRC-PLATFORM-EVOLUTION.md` as the strategic architecture and sequencing plan. This is a post-release roadmap, not an expansion of the current release cutline. Do not pull its work into FWRC unless a release-critical defect requires it.

## Core release acceptance gates
- [ ] Platform and Android CI pass on the final release candidate; archive and verify the Android debug/release build output appropriate to the current authorization.
- [ ] Complete browser and Android authentication, token refresh/expiry, tenant/workspace selection, Eve session creation/resume, approval interactions, streaming, and sign-out verification. Clearly distinguish automated CI from physical-device and live-service verification.
- [ ] Complete tenant ownership, membership revocation, authorization, and cross-tenant isolation tests across routes, sessions, workspaces, artifacts, and execution resources.
- [ ] Complete screenshot input and vision-assisted engineering in browser and Android: secure image selection/upload, server-side validation, tenant/workspace authorization, local vision capability checks, safe delivery of image-derived evidence into Eve sessions, and automated plus real-model end-to-end verification. No metered provider fallback.
- [ ] Complete durable execution/recovery behavior, including worker restart, cancellation, output replay, process termination, workspace recovery, quotas, and orphan cleanup. Do not enable a provider for customer workloads until its operational recovery and security boundaries are verified.
- [ ] Complete the self-hosted/free-by-default operating path and document every required credential, optional paid integration, provider limitation, backup, restore, and operator procedure.
- [ ] Complete independent security review, dependency/license review, release packaging, and a release-readiness report that identifies any remaining limitations.
- [ ] Run end-to-end acceptance against an authorized Preview environment. Deployment is permitted only after provider usage and free-tier limits are checked; where live credentials, physical hardware, or account authorization are unavailable, record the gate as blocked rather than inferred complete.

## Lean release cutline

The release is a dependable engineering workflow, not a showcase of every experimental subsystem. This cutline supersedes older aspirational checklist items below when they conflict.

### Release-critical
1. Browser and Android clients with authenticated session lifecycle, tenant/workspace authorization, and reliable reconnect.
2. Core Eve coding workflow: repository inspection, planning, tool execution, streaming, cancellation, approvals, and recoverable task state.
3. Secure screenshot input in both clients. The browser and Android attachment flows and the authenticated local-vision route are implemented and covered by automated tests. A real configured local vision-model end-to-end run is still required.
4. Tenant isolation, authorization/revocation, bounded execution, auditability, and approval enforcement.
5. Free-by-default/self-hosted operation, durable persistence, backup/restore, and a tested private Android distribution path.
6. Independent security/dependency review and evidence-based release report.

### Explicitly deferred or cut from this release
- Public app-store publication and store-review work: cut; distribute privately.
- Unreal and Godot integrations: post-release.
- Voice and speech interfaces: optional experiments, off by default, not release gates. Remove them if they materially increase build, privacy, or operational risk.
- Multi-agent teams, committee review, and elaborate market bidding: defer. First complete reliable single-agent assignment and outcome measurement.
- Fine-tuning, LoRA/QLoRA, distillation, and training jobs: retain governance and experiment contracts; defer execution until a measurable benchmark/use case and verified non-billable compute exist.
- Vector/semantic search: defer until lexical retrieval is measured and shown insufficient.
- Sprites execution: opt-in prototype only; no customer workloads until provider conformance, isolation, interruption recovery, and live security tests pass.
- Optional paid providers, hosted vision, paid infrastructure, and quota upgrades: not part of the default release; no activation without separate cost approval.

### Completion order
1. Close authentication, tenant/workspace, session-resume, cancellation, and approval E2E gaps.
2. Close durable execution side-effect, recovery, quota, and orphan-cleanup gaps.
3. Run browser and Android screenshot-flow tests, then a real local vision-model acceptance test.
4. Complete self-hosted database/object-storage wiring, migration review, backup/restore, and authorized Preview acceptance.
5. Complete physical-device acceptance, App Link, protected signing, private-distribution procedures, independent security/dependency review, and release report.

Do not remove security, privacy, tenant isolation, evidence provenance, cost controls, or recovery safeguards to shorten the schedule. If a deferred feature blocks a core milestone, disable or remove that feature rather than weakening a release-critical boundary.

## Historical continuation checkpoint (2026-12-24, superseded by 2026-12-25)

- PR #31 remains open and draft. No merge or production release action has been taken.
- Isolated Neon Preview branch `preview/feat/android-native-client-final` has migrations `0001` through `0011` applied. All 12 project-intelligence/orchestration tables and all three task-lease columns are present; there are no running tasks.
- The private `engineering-workspaces` object-storage bucket exists on the isolated branch and is empty. Preview-only endpoint, region, branch pin, scoped storage credential, and dedicated smoke token are configured. Application-level upload/read-back/delete verification remains outstanding because the available deployment fetch path cannot issue the required authenticated POST.
- Vercel Preview is READY at `https://engineering-director-preview.vercel.app`, deployed from this branch. Sign-in and OAuth callback pages return 200; unauthenticated tenant and workspace API requests return 401. No runtime errors were reported in the last 30-minute check.
- Main CI passed for the preceding branch head, including typecheck, unit tests, all 11 migration tests, OpenCode mock-provider protocol, application builds, self-hosted OAuth checks, and durable Postgres recovery. A subsequent commit adds explicit license-policy classification and tests.
- Android native client CI previously built and uploaded a debug APK. The current Android run is rebuilding after adding a manifest permission gate; CI will assert the lean APK contains neither CAMERA nor RECORD_AUDIO permissions.
- The latest dependency inventory found 294 packages across 16 license expressions. LGPL-3.0, LGPL-3.0-or-later, MPL-2.0, CC-BY-4.0, Python-2.0, and unusual/alternative expressions are now flagged for human policy review; optional/platform-specific packages must be checked against the actual redistributed runtime image before drawing legal conclusions.
- Full authenticated browser/mobile E2E, local vision-model acceptance, physical-device acceptance, object-storage live smoke test, release signing, and Android App Link verification remain outstanding.
- No production database migration, production deployment, paid service, or merge was performed.

## Historical verified checkpoint (superseded by 2026-12-24 checkpoint)

- Current continuation branch: `feat/android-native-client-final`; latest application-code verification head: `b4edc3646f7ccf3cff27a09f156050f0b15f7d4e`. Documentation-only follow-up commit `ab815cb2947d6db9a96efb664959f2e509679913` corrects the Preview migration state in `TESTING.md`; its CI is pending. PR #31 remains open, draft, and unmerged. PR #29 is superseded; PR #26 remains the draft parent; PR #30 is deferred post-release.
- Platform CI [run 51461578901](https://github.com/lebowskism-beep/engineering-director/actions/runs/51461578901) passed on application-code head `b4edc3646f7ccf3cff27a09f156050f0b15f7d4e`, including TypeScript, unit tests, PostgreSQL schema/migration checks, Next.js/Eve builds, self-hosted OAuth build, application smoke test, durable Postgres Workflow evaluation, and process-restart recovery.
- Android CI [run 51461579038](https://github.com/lebowskism-beep/engineering-director/actions/runs/51461579038) passed on the same head, including Expo compatibility, Android/shared TypeScript, JavaScript bundle export, native project generation, Gradle `assembleDebug`, and artifact upload.
- Debug artifact `engineering-director-android-debug`, artifact ID `17717575952`, archive size 73,037,543 bytes, expires 2027-01-06. GitHub's SHA-256 `dd62e769d1d0834a69570f3c9e94605900d2fbe8df682ddd647b9f920d5f6e15` was independently reproduced after download. ZIP integrity passed. The contained `app-debug.apk` is 193.2 MB; its SHA-256 is `cf37a7ee7e69504f9c034715c85dbd9cb1991cfc55feee92078e5b892972a048`; APK ZIP integrity passed and AndroidManifest.xml plus 21 DEX entries are present. This verifies the debug artifact only, not installation, runtime behavior, release signing, or physical-device compatibility.
- Android is Preview/debug only. The custom `engineeringdirector://oauth/callback` scheme is Preview-only and is not acceptable for a privately distributed release. A verified Android App Link, protected release signing, private-distribution packaging/recipient-update procedures, and physical-device validation remain outstanding. Public app-market publication is out of scope. No Android SDK emulator or adb is available in the current verification environment, so physical-device acceptance is blocked pending an actual device.
- Read-only Neon inspection on 2026-12-23 confirms the isolated `preview` branch `br-square-cherry-bnebyc7x` is ready on PostgreSQL 17. The provider-owned `neon_auth` schema exists, but `app.schema_migrations` and application tables are absent; no application migrations have been applied. The private `engineering-workspaces` object-storage bucket exists and currently contains zero objects/folders. No application upload/read-back/integrity test has been performed.
- The Preview Postgres endpoint was observed idle, configured at 0.25 CU, with automatic suspension disabled. This is configuration/state evidence, not a billing or remaining-quota measurement.
- Vercel Preview environment inspection for project `engineering-director`, branch `feat/android-native-client-final`, returned no environment variables. Required application database/auth/storage values are therefore not wired to this branch. Do not deploy until environment configuration, secrets, storage credentials, provider selection, usage, and rollback are verified.
- Render's active OAuth Preview service still reports service-level auto-deploy enabled; service metrics returned no usage series, and current shared free-tier headroom could not be established through the connected tools. Do not trigger a Render deploy until Billing > Monthly Included Usage and rollback safety are checked.
- Source-level tenant authorization review found active tenant membership and tenant/workspace scoping checks, fail-closed revoked/inactive membership handling, and private/no-store cache policy on authenticated APIs. These are source/test findings, not live cross-tenant E2E acceptance.
- Remaining release gates: authenticated browser and Android E2E (sign-in, token expiry/refresh, tenant/workspace selection, Eve session creation/resume, approvals, streaming, sign-out); physical-device testing; tenant ownership/revocation and cross-tenant isolation across routes/sessions/workspaces/artifacts/execution; durable worker/process recovery and orphan cleanup; removal/replacement of remaining Vercel disposable-execution dependency; self-hosted operator, backup/restore and credential procedures; dependency/license and independent security review; verified App Link and protected release signing; private-distribution packaging and recipient/update/revocation procedures; authorized Preview E2E acceptance.
- No Preview deployment, application migration, storage write, paid provisioning, billing change, quota increase, or production change was performed. PR #31 remains draft/unmerged. Do not treat CI as a substitute for live service, physical-device, or independent security acceptance.

---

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


## Historical Sprites provider checkpoint (2026-12-23)

- [x] Tenant-bound session registration and deterministic Sprite identity.
- [x] Fail-closed resume: verify exact Sprite identity and deny-all policy before starting an existing stopped resource; never recreate a missing resource during resume.
- [x] Idle stop and session-end delete with active process registry fencing.
- [x] Reject command working directories outside the workspace and reject environment forwarding until a secret-safe transport exists.
- [ ] Latest CI and Android APK verification must pass before considering this checkpoint validated.
- [ ] No live Sprite, Fly account, token, or paid resource has been provisioned. Sprites 2 compliance/data-residency limitations must be resolved before production use.
- [x] A first-party approval-gated durable command service uses Eve `ctx.callId` and a payload hash to identify the remote process; the output-chunk ledger and adapter support process reattachment.
- [ ] Verify live Eve workflow replay after worker loss, including call-ID stability, output replay, and tool-result completion. The end-to-end recovery contract is not yet proven.


## Historical deployment safety and verification addendum (2026-12-24, 18:10 UTC)

This addendum supersedes earlier statements in this file about the current Preview environment and deployment readiness.

- PR #31 is still open, draft, and unmerged. Its current head is `dcba4d20e55849ffa30350f1ffbfb5a43d425432`. Platform CI run [51637902341](https://github.com/lebowskism-beep/engineering-director/actions/runs/51637902341) and Android CI run [51637902368](https://github.com/lebowskism-beep/engineering-director/actions/runs/51637902368) both completed successfully on that exact SHA.
- The Vercel team is on the Hobby plan. The isolated Preview branch has branch-scoped `DATABASE_URL` and `DATABASE_URL_UNPOOLED` (encrypted, not decrypted), a matching `MIGRATION_EXPECTED_DATABASE_HOST`, Neon Auth configuration, branch-pinned object-storage configuration and credentials, the dedicated storage smoke token, the OpenRouter route configuration, and the explicit local sandbox provider. Secret values were not read or copied. The Neon Preview branch target matches the expected isolated endpoint; migration ledger entries `0001` through `0011` and the application schema were previously verified there.
- The currently assigned Vercel Preview deployment is READY, but it is built from older commit `a9fa3aa5577065073a54e866ddc8c2021e28c960`, not the current PR head. A fresh unauthenticated request to `/api/tenants` returns the expected HTTP 401 JSON response with `Cache-Control: private, no-store`; this verifies routing into application authentication on the currently deployed version only. The last 30-minute Preview runtime-log query returned no warning/error records. Do not describe this as acceptance of the current PR code.
- The existing Vercel deployment is a known READY reference, but Vercel does not currently mark it as a rollback candidate. A tested rollback/promotion path has not been established.
- Render OAuth bridge service `engineering-director-oauth-preview-xgbj` is on the Free plan, running, and configured with service-level auto-deploy disabled on `feat/android-native-client-final`. Its latest successful deployment is commit `5aa567ad6da2d79d93742d45ab27ab6ad5155ac1`, which points the bridge at the isolated Preview Neon Auth branch. Its required Neon Auth environment-variable names are present; secret values were not read. Build logs show Next.js Ready and the service live. The sampled recent application logs contain no warnings/errors; request logs and CPU/instance-count metrics returned no data. Available bandwidth samples total only a few megabytes across the observed Dec 23-24 period, but they do not establish monthly workspace instance-hour or pipeline-minute usage.
- Account-level free-tier headroom remains unverified. The Vercel billing-charges endpoint returned `costs_not_found`, which is not evidence of zero usage; the available Vercel Hobby runtime-log API only retains one hour. Render's connected tools do not expose the workspace's Monthly Included Usage balance. Therefore the required Vercel and Render quota checks are still blocked.
- Decision: **do not deploy the current PR head to Preview yet**. The CI gate is satisfied, and the Preview database/auth/storage configuration is substantially in place, but free-tier headroom and a verified rollback path are not. No deployment, migration, paid provisioning, billing change, merge, or Production operation was performed during this check.
- Remaining live acceptance still includes authenticated browser/Android E2E, actual Preview storage upload/read-back/integrity/delete, local vision-model execution, physical-device Android testing, App Link verification, and release signing. Passing CI does not close those gates.


## Historical FWRC continuation checkpoint (2026-12-24, 18:40 UTC)

This checkpoint supersedes earlier verification claims above where they conflict with the current branch state.

- Current branch: `feat/android-native-client-final`. Current documentation head after adding the FWRC gate: `d0655dd44d3e94fe8e945e439be0f44e1f94297a`. Latest application-code head verified by both CI workflows: `abbdebad4a8769b24a700e52e0d56a19565b702a`.
- Platform CI run [51643854350](https://github.com/lebowskism-beep/engineering-director/actions/runs/51643854350) and Android CI run [51643854221](https://github.com/lebowskism-beep/engineering-director/actions/runs/51643854221) both completed successfully on the exact application-code SHA `abbdebad4a8769b24a700e52e0d56a19565b702a`.
- Android CI completed all steps, including Android/shared TypeScript, Expo dependency compatibility, JavaScript bundle export, native project generation, universal debug APK build, manifest permission checks, embedded bundle/Preview API configuration checks, arm64-only APK build, and both artifact uploads.
- Artifact `engineering-director-android-arm64-debug` (ID `17792740749`) archive digest reported by GitHub: `sha256:bac5f37b22ff00253661567a5419186a27834764eca08231f4e1364bb0857a2b`. Downloaded APK: 61,737,390 bytes; APK SHA-256 `980cd069d53dda365c2f558195ab0933286fb65933961d89810fc6430583567b`. ZIP integrity passed; native libraries are arm64-v8a only; embedded JavaScript bundle and Preview API URL are present.
- Artifact `engineering-director-android-debug` (ID `17792276838`) archive digest reported by GitHub: `sha256:f4005d352c2592055294e697d200b9bbc02bcb97095813603d373111c48e6c45`. Downloaded APK: 195,027,877 bytes; APK SHA-256 `9047ba1206524a829ede32d5d8c0b05a66190f22e4005fbe1946ba5cda3aec5e`. ZIP integrity passed; native libraries include arm64-v8a, armeabi-v7a, x86, and x86_64; embedded JavaScript bundle and Preview API URL are present.
- Both APKs passed the workflow's manifest permission gate, which rejects CAMERA and RECORD_AUDIO. Both are debuggable Preview artifacts, not release-signed distribution builds. Physical-device installation/runtime tests, verified App Links, and release signing remain outstanding.
- Added `docs/FULLY-WORKING-RELEASE-CANDIDATE.md` as the authoritative acceptance contract. It defines ten critical gate groups, evidence levels, and the rule that any blocked or unverified critical gate prevents FWRC designation.
- PR #31 remains open, draft, and unmerged. No Preview deployment, production operation, paid provisioning, billing change, or merge was performed.
- FWRC is **not yet achieved**. Remaining critical acceptance includes authenticated browser/Android E2E; live tenant-isolation and membership-revocation tests; real object-storage upload/read-back/integrity/delete; live durable workflow/process-restart recovery; free/paid model-routing and provider-failure acceptance; local vision-model execution; physical Android device acceptance; App Link verification; release signing; verified free-tier headroom and Preview rollback; backup/restore; and independent security review.
- Deployment remains gated. The existing account-level quota and tested rollback evidence are insufficient to justify a Preview deployment. No user action is required for the current CI/artifact work; physical-device and authenticated user-flow acceptance will require an authorized device/session when that stage is reached.
