# Changelog

## Unreleased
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
- Added a read-only npm dependency planning tool that validates package.json and package-lock.json from one immutable commit, exact npm patch pinning, fixed registry origins, strong SRI metadata syntax/algorithm/length, no local links, and a 100-package cap. It does not verify artifact bytes. It returns a repository/commit-bound plan ID consumed by the separate always-approval-gated acquisition tool.
- Added a disposable npm lockfile v3 transformer that maps every package entry to a SHA-256-derived local tarball path while preserving SRI metadata. Added a no-network integration test for `npm ci --offline --ignore-scripts`, including proof that package `postinstall` does not run. The transformer is used only by the always-approval-gated offline installer; it does not acquire artifacts itself.
- Added bounded npm tarball preflight using `tar@8.1.12` with no extraction: gzip expansion and archive-size limits, entry/file-count and path-depth bounds, package-root validation, duplicate/case-collision detection, and rejection of symlinks, hard links, special files, traversal, malformed archives, and package identity metadata that is missing or invalid.
- Added an internal transactional npm v3 dependency-bundle coordinator and Vercel Sandbox snapshot adapter. The adapter creates a fresh deny-network microVM, stages verified tarballs, runs archive preflight without extraction, records package metadata, and commits the bundle as an immutable snapshot.
- Added separate agent-facing `acquire_npm_dependency_bundle` and `install_npm_dependencies` tools. Both use an always-required human approval prompt and session-scoped state to bind calls to the exact source plan and verified bundle. The installer reads only registered working files, verifies artifact hashes, installs offline with lifecycle scripts disabled, and runs only the fixed Node test command. Live hosted approval/microVM verification and exact npm toolchain provisioning remain open.
- Added fresh human approval to the dependency-free `run_node_tests` tool, so all project-code execution paths require per-call approval. Added explicit command timeouts for runtime checks, artifact hashing, archive preflight, npm installation, and Node tests.
- Bound both project test execution tools to a trusted per-repository workspace revision. Workspace edits and GitHub staging mark mutations in progress; approval and execution reject stale/unstable revisions, and execution rechecks after collecting the complete in-memory file snapshot. Added a read-only revision inspection tool and unit tests for overlapping mutations and invalidation.
- Stop the temporary deny-network npm bundle-builder microVM immediately after its immutable snapshot is committed, rather than leaving it running until the session timeout.
- Reject npm bundle commits when cancellation arrives during snapshot creation; check cancellation immediately before and after the asynchronous snapshot operation, with a regression test for the race. Sandbox shutdown is also idempotent, preventing duplicate stop requests when cancellation and rollback overlap.
- Make dependency-enabled installation sandbox shutdown idempotent across cancellation and final cleanup. Propagate abort checks through bounded verification/install/test commands, and preserve cancellation as a cancellation result rather than misreporting it as an invalid bundle. Abort checks also run after asynchronous bundle reads and workspace writes.

## Phase 1
- Established private repository baseline and recovery anchor.
- Added Eve-based agent foundation with default tools disabled.
- Added deterministic action classification with fail-closed validation.
- Added GitHub repository target validation and structured project planning.
- Added architect and independent QA reviewer agent definitions.
- Added engineering workflow, approval policy, security model, and project documentation.
- Added GitHub Actions CI for typecheck, unit tests, and Eve build.
- Verified Phase 1 CI successfully on the feature branch.
