# Testing

## Commands
- `pnpm typecheck`: TypeScript static checks.
- `pnpm test`: deterministic unit tests.
- `pnpm build`: Next.js application and Eve integration build.
- `pnpm check`: all checks in sequence.

## Automated coverage
- Action policy: routine reads, production approval, destructive recovery gate, external spending, missing targets, and invalid cost estimates.
- Repository target parser: canonical GitHub identifiers, hostile hosts, nested paths, embedded credentials, and empty targets.
- Project planning: phased plan generation, canonical repository normalization, invalid repository rejection, and required input validation.
- GitHub adapter: public unauthenticated requests, optional bearer-token authentication, permission failures, traversal, response limits, base64, and UTF-8 handling.
- Workspace paths and content: repository-scoped paths, traversal, absolute paths, backslashes, reserved metadata paths, NUL content, and 100 KB limits.
- Repository staging: immutable commit SHA and GitHub source metadata validation, trusted session-state baseline digests, interrupted-stage recovery, restaging safety, and refusal to overwrite local edits.
- Workspace tools: mocked sandbox reads/writes, missing files, bounded unified diff behavior, and invalid paths.
- Workspace file registry: repository/path key isolation, deterministic listing, and explicit baseline provenance for staged versus newly created files.
- Workspace revision tracking: stale approval invalidation, active mutation blocking, overlapping mutation accounting, and idempotent mutation completion.
- Neon Managed Better Auth: local-JWKS EdDSA signature, exact issuer, expiry and subject verification; tenant selection, tenant-scoped principal mapping, active-membership denial, and fail-closed database errors. Model preference lookup failure falls back to the reviewed default model without blocking authenticated sessions.
- Model preferences: live AI Gateway model allowlist, unsupported-model rejection, default selection, per-user persistence, authenticated same-origin preference API, and dynamic Eve model routing.
- Tenant context: single-tenant auto-selection, explicit multi-tenant selection, membership enforcement, malformed and unauthorized tenant-hint rejection, idempotent tenant creation, and first-owner membership provisioning.
- Durable workspace coordination: registered Eve session ownership, operation idempotency-key binding, approval-free allowlist for bounded workspace file writes/staging only, fencing-token lease renewal, terminal result replay, busy-workspace rejection, expired-lease quarantine, durable revision reads, snapshot row-lock serialization, stale revision rejection, and viewer execution denial.
- npm CLI toolchain: exact-version metadata validation, fixed registry origin, integrity acquisition, bounded archive preflight, separate toolchain-manifest provenance, safe extraction, exact CLI-version verification, and offline installer invocation.
- Web API/UI: authenticated tenant API route tests for organization listing, owner creation, idempotency, first-personal-tenant bootstrap, same-origin enforcement, malformed and oversized requests; model allowlist, preference persistence, authenticated preference API, and dynamic Eve model routing tests. Live browser sign-up/sign-in, Neon cookie/JWT proxy, tenant bootstrap, workspace creation, model switching, Eve session, approval and resume flows remain end-to-end verification gates.
- Transactional database layer: serializable request-scoped transaction lifecycle, lock/statement timeouts, rollback and cleanup, active tenant-membership lookup, operation claim/idempotency, approval binding, fencing-token allocation, lease renewal, expired-lease quarantine, initiating-user binding, terminal replay, quota finalization, and audit writes.
- First-tenant provisioning: normalized tenant names, verified-subject ownership, per-user idempotency, replay of completed tenant creation, revoked-membership denial, incomplete-reservation fail-closed behavior, and audit-write failure propagation.
- Workspace provisioning: canonical GitHub URL normalization, active tenant membership and viewer-role checks, per-user/tenant idempotency, replay of completed workspace creation, cross-repository key conflict, incomplete-reservation denial, and audit-write failure propagation.
- Eve session registry: tenant/workspace membership validation, active-workspace enforcement, verified principal binding, idempotent replay, conflicting workspace/user denial, closed-session non-reactivation, and audit-write failure propagation.
- Workspace startup and session binding: tenant-scoped workspace creation tool compiles in the Eve agent; automatic single-active-workspace selection, multi-workspace selection requirement, and no-workspace state are covered by AuthFn tests.
- Guarded migration runner: production and pooled-endpoint rejection, dry-run without a connection, advisory-lock lifecycle, checksum recording/replay, unknown migration refusal, checksum mismatch refusal, and failure cleanup. CI invokes `pnpm db:migrate` in dry-run mode only. A read-only inspection of the isolated Neon Preview branch on 2026-12-23 found no application `app` schema, migration ledger, or application tables; therefore no live application migration is currently verified as applied. The provider-owned `neon_auth` schema is separate. The private `engineering-workspaces` bucket exists but is empty, and no application upload/read-back/integrity test has been performed. Production was not modified.
- Workspace diff: re-fetches original content at the immutable commit SHA, verifies trusted SHA-256/size metadata, passes baseline content only through a shell-quoted fixed diff command, and reviews new files against an empty baseline without GitHub fetch.
- Static validation: JavaScript/JSX and TypeScript syntax parsing, JSON parsing, unsupported extensions, bounded diagnostics, invalid text, and sandbox path isolation.
- Execution provider: hosted-provider selection, fail-closed behavior for unknown/unavailable providers, disposable sandbox creation, opaque snapshot-backed creation, file/command delegation, and provider-neutral cleanup contract.
- Isolated Node runner: fresh disposable microVM settings, deny-all network, no credentials, selected-repository-only file transfer, credential-path and high-confidence token-pattern exclusion, dependency-manifest blocking, supported test-file detection, 20 MB/400-file transfer bounds, 30-second command timeout, independent 16 KB output caps, cancellation propagation, sandbox deletion on success and failure, and an always-required human approval gate before execution.
- Node dependency manifest analyzer: valid/invalid JSON, package manager and staged lockfile matching, ambiguous lockfiles, missing package-manager declaration, lifecycle script detection, output bounds, untrusted metadata sanitization, and oversized manifest rejection.
- npm lockfile analyzer: npm v2/v3, unsupported legacy formats, registry and external origins, non-default registry ports, non-HTTPS/credentialed/invalid URLs, missing/malformed/SHA-1-only effective integrity metadata, linked packages, install-script flags, bounded package details, and oversized lockfile rejection.
- npm artifact integrity verifier: SHA-512 verification, modified-byte mismatch, strongest-algorithm selection without weaker fallback, multiple strongest digests, weak SHA-1 reporting, missing/malformed metadata, and 50 MiB input rejection.
- Trusted npm downloader primitive: fixed registry-origin validation, credentials/query/fragment/backslash/custom-port rejection, manual redirect refusal, HTTP status handling, declared and streamed byte limits, response-body cancellation, content-length mismatch, empty responses, preflight rejection of malformed/missing/SHA-1-only metadata before network access, byte-level SRI mismatch, and pre-aborted caller cancellation.
- npm lockfile artifact selector: v2/v3 selection, scoped and nested package keys, traversal/whitespace rejection, missing entries, linked packages, malformed package metadata, external/custom-port URLs, missing/malformed/SHA-1-only integrity, install-script metadata, control characters, unsupported versions, invalid JSON, and oversized lockfiles.
- Immutable npm artifact broker: full commit SHA enforcement, exact GitHub repository/path/ref provenance, lockfile size consistency, package-key selection, no download on unsafe/missing entries, independent byte-integrity verification, and downloader byte-count consistency.
- npm install plan: exact npm patch version pin, immutable package.json/package-lock provenance, matching root metadata, npm v2/v3 only, 100-package cap, strong SRI metadata format and fixed registry origin for every entry, linked-package rejection, install-script warnings, deterministic plan ID, and no download/install side effects.
- Offline npm lockfile rewrite: npm v3 only, one verified SHA-256 reference per locked package, deterministic internal artifact paths, preservation of SRI and package metadata, unknown/duplicate/missing reference rejection, fixed registry validation, and 100-package cap.
- Offline npm integration: creates a local fixture tarball without network, rewrites the disposable lockfile to a local artifact path, runs `npm ci --offline --ignore-scripts`, verifies the installed module, and confirms the fixture's `postinstall` marker was not created.
- npm tarball preflight: valid npm package archives, corrupt gzip/tar data, compressed/expanded size limits, decompression ratio, entry count, path length/depth, package-root and package.json identity requirements, malformed/missing name/version metadata, traversal, absolute/outside paths, duplicate/case-colliding paths, parent/child conflicts, symlinks, hard links, and special file types.
- npm dependency bundle acquisition: immutable plan-ID match before side effects, v3-only gate, no-dependency short circuit, sequential downloads, independent SRI re-verification, package identity/digest/size matching against isolated preflight, compressed/expanded aggregate budgets, source-provenance failure, rollback on download/preflight/budget/cancellation failures, and no rollback after the transaction commit boundary.
- Snapshot-backed offline npm installer: immutable plan and bundle provenance matching, content-addressed artifact SHA-256 verification inside the microVM, content-addressed npm CLI archive SHA-256 verification, isolated safe extraction, exact CLI `--version` verification, Node engine checks for both the CLI and project, offline lockfile rewrite, fixed `node /tmp/engineering-director-npm-cli/bin/npm-cli.js ci --offline --ignore-scripts` invocation, fixed Node test command, lifecycle-script reporting, 5-second version/hash checks, 3-minute install timeout, 30-second test timeout, output caps, and disposable sandbox cleanup.
- Approval-gated Eve tools: TypeScript/Eve build verification for every-call approval policies on dependency acquisition, dependency-enabled installation, and dependency-free test execution; source-plan/bundle state binding; complete package lists; workspace-path previews; and registered-workspace-only file transfer. Approval prompts have not been exercised in a live hosted session.
- Workspace provenance: accepts new files without baselines, requires existing-file baseline metadata, rejects mixed commit SHAs, invalid repository identities, duplicate paths, and malformed commit hashes.
- Vercel npm bundle transaction: deny-network sandbox configuration, trusted runtime transfer, content-addressed tarball staging, isolated preflight command, repeated-blob deduplication, bundle manifest contents, immutable snapshot commit, rollback/stop behavior, and cancellation.
- npm preflight runtime packaging: verifies the exact pinned `tar@8.1.12` ESM runtime and fixed CLI/runner assets are packaged within bounded file-count and byte limits.

## Latest code CI evidence

The latest integrated CI run #51160877655 completed successfully on commit `a1f132c`: 373 tests across 49 files, PostgreSQL schema/migration checks, TypeScript typecheck, and production Next.js/Eve build.
- Dependency installation: passed.
- TypeScript typecheck: passed.
- Unit tests: **222 passed across 31 test files**.
- Eve build: passed.

Run URL: https://github.com/lebowskism-beep/engineering-director/actions/runs/51127061393


## Not yet verified
- Live public-repository inspection inside an Eve session.
- Live Vercel Sandbox provisioning and workspace tool calls.
- Private-repository staging with an optional fine-grained token.
- Live hosted isolated microVM execution against representative dependency-free Node test fixtures.
- Live hosted approval-gated dependency provisioning and general project build/test commands.
- Browser-based end-to-end workflow and live model generation (Vercel requires a payment card to activate AI Gateway credits).
- Independent security review.

## Required before release
- Review the complete diff.
- Verify no secrets or production credentials are present.
- Verify the Vercel sandbox remains deny-all network and receives no trusted credentials.
- Complete an independent security review.
- Record checks not performed; never infer success from a successful build alone.

## Durable workspace checkpoints

- Snapshot archive codec: deterministic bounded gzip envelope, canonical repository identity, stable manifest digest, per-file SHA-256 and UTF-8 size, source-commit baseline validation, duplicate/case-collision/path traversal rejection, aggregate file/byte limits, bounded decompression, wrong-repository rejection, and archive/manifest tamper rejection.
- Neon Object Storage adapter: exact SigV4 reference-vector signature, branch/region endpoint binding, content-addressed key-to-payload digest matching, path-style URL construction, redirect denial, abort-signal propagation, bounded content-length/body reads, download digest verification, 404 semantics, and idempotent deletion.
- Snapshot lifecycle repository: active tenant/workspace/member checks, owner and operation identity, workspace revision match, active operation fencing token and lease validity, idempotent intent replay, content-addressed object-key binding, verified byte count/digest before commit, latest-checkpoint pointer update, cross-tenant isolation, and reconciliation state transitions.
- Snapshot persistence saga: pre-reservation cancellation, operation lease renewal, immutable-object reuse, upload-before-read-back ordering, archive/manifest verification before metadata commit, uncertain upload/commit outcomes marked for reconciliation, and no duplicate upload when a verified content-addressed object already exists.
- Approval-gated `checkpoint_workspace`: hosted-runtime gate, mandatory user approval, stable session and durable revision checks, registered workspace files only, sensitive-path and high-confidence credential-pattern refusal, source provenance validation, bounded archive construction, and durable operation lease coordination.
- Restore tool unit tests cover mandatory Eve approval, checkpoint identity/revision checks, empty-workspace refusal, successful writes and read-back verification, and fail-closed handling of read-back mismatch. They do not replace live hosted approval or restore testing. Live Vercel authentication, real Neon S3 upload/download, and hosted checkpoint restore remain unverified. Automated interrupted-operation reconciliation remains unimplemented. Do not treat unit tests as live integration evidence.
- Latest verified CI: run #1914 on commit `15660fc05b7d265489181d33b061a7efe424d068` passed PostgreSQL schema/migration checks, migration dry-run safety, TypeScript typecheck, 435 tests across 56 files, the Next.js production build, and the Eve/Nitro build with sandbox prewarm skipped.
