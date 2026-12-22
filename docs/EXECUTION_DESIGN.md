# Controlled Execution Design

## Status

The editing workspace uses Eve's native per-session sandbox API. A separate direct `@vercel/sandbox` SDK integration creates a fresh disposable microVM for each permitted Node test run. No GitHub write, merge, or deployment capability is included.

## Goal

Allow Engineering Director to stage and edit repository files in its Eve session workspace, then run a narrowly scoped Node test command in a separate disposable microVM without giving project code access to trusted Eve state, sibling repositories, credentials, or network access.

## Runtime architecture

1. **Trusted Eve runtime**
   - Validates repository targets, paths, content sizes, and execution requests.
   - Owns GitHub and Vercel credentials.
   - Uses authored tools and `ctx.getSandbox()` to access the current Eve session's sandbox.
   - Transfers only explicitly requested repository files into the sandbox.
   - Collects bounded outputs and reports observed evidence.

2. **Eve session sandbox**
   - One sandbox is owned by an Eve session and managed by Eve's lifecycle.
   - On Vercel, use the native Vercel Sandbox provider with one vCPU and deny-all egress. Local development explicitly uses Eve's constrained just-bash provider, which is not a full Linux execution environment.
   - Apply `networkPolicy: "deny-all"` to the Vercel provider at environment configuration.
   - Use one vCPU for hosted Vercel sessions where supported.
   - Keep the sandbox filesystem separate from the app runtime.
   - Do not copy GitHub, Vercel, model-provider, or production credentials into the sandbox.
   - Do not call `stop()` after an individual tool call; Eve owns session sandbox lifecycle and removes it when the session ends.

3. **Disposable execution microVM**
   - Create a fresh Vercel Sandbox with `persistent: false` for every test invocation.
   - Set `networkPolicy: "deny-all"`, one vCPU (2 GB provisioned memory), a 60-second sandbox session timeout, and a 30-second command timeout.
   - Transfer only registered working files from the selected repository. Never transfer original baselines, other repository workspaces, credentials, or environment secrets.
   - Block known credential-bearing paths before reading their contents into the trusted tool runtime, and scan file contents for a small set of high-confidence private-key and token patterns before transfer. These safeguards are not a general-purpose secret scanner.
   - Run only the server-authored `node --test --test-reporter=dot` command. Do not accept a command, args, environment, working directory, or test filter from the model.
   - Refuse projects with non-empty dependency declarations, unsupported test layouts, invalid paths, oversized workspaces, or known credential-bearing paths. No package installation or package scripts are run.
   - Cap stdout and stderr at 16 KB each while continuing to drain both streams, forward cancellation, and delete the sandbox after every invocation.
   - Vercel Sandbox microVMs are isolated from other sandboxes. Each run consumes Sandbox creation and compute quotas; account-specific plan limits and billing apply.

4. **Evidence and review**
   - Every command result records the exact fixed command, exit code, bounded stdout/stderr, and duration.
   - Non-zero exit codes are failures even when the sandbox API call resolves.
   - Generated changes are returned as a bounded diff for review.
   - The agent reports changed files, test results, and limitations.
   - No automatic push, PR creation, merge, or deployment is included.

## Repository transfer

The staging tool fetches one regular UTF-8 text file through the trusted read-only GitHub adapter at a full 40-character commit SHA, then writes it into the session sandbox. Public repositories need no token. Private repositories may be staged when the optional fine-grained read-only token is configured in the trusted runtime. The token is never copied into the VM, command arguments, environment, output, or model context. Do not let a model-controlled URL choose an arbitrary source host.

## Workspace contract

- All paths are relative to a fixed repository workspace root.
- Reject absolute paths, parent traversal, backslashes, control characters, empty segments, and invalid path segments.
- Limit each text file to 100 KB and unified diff output to 220 KB.
- Apply a best-effort aggregate ceiling of 20 MB and 400 files per repository workspace before writes and staging. Usage is measured from the sandbox filesystem and malformed or failed measurements block the write.
- These application-level checks are not atomic across concurrent tool calls. Eve's `defineState.update()` is a read/replace operation, not a transactional lock. Eve's execution model also warns that a workflow world may redeliver a step while the earlier attempt is still running, so both attempts can execute and interrupted side effects may repeat. Agent instructions to serialize mutations are only a mitigation. Before concurrent workspace mutation or project execution is enabled, use durable transactional coordination with leases/fencing tokens, stable operation IDs, and replay-safe writes. A provider-enforced hard quota is also required.
- Store only the original file's SHA-256 digest, size, and immutable commit SHA in trusted Eve session state. Never store original contents in the executable workspace.
- Refuse to overwrite pre-existing workspace files, conflicting baselines, or local edits during restaging.
- Stage regular UTF-8 files only; reject symlinks, submodules, and binary files.
- Do not expose arbitrary filesystem paths or host filesystem access.

## Execution contract

The Eve session workspace exposes scoped file reads/writes, immutable-commit staging, trusted session-state baseline metadata, bounded unified-diff review, and static syntax validation for JavaScript, TypeScript, and JSON.

The separate isolated runners expose two narrow project-code execution workflows: dependency-free Node tests, and offline npm installation followed by the same fixed Node test command. Both require fresh human approval on every invocation.
- It transfers only the selected repository's registered working files into a fresh disposable Vercel microVM. Original baselines and sibling repository workspaces remain outside the VM.
- The VM has deny-all network access, no credentials or environment secrets, one vCPU (2 GB memory), a 60-second session timeout, and a 30-second Node test command timeout.
- It runs only `node --test --test-reporter=dot`; the model cannot supply a command, shell fragment, arguments, environment, working directory, or test filter.
- It refuses known credential-bearing paths, projects with declared npm dependencies, unsupported JavaScript test layouts, invalid files, and workspaces over 20 MB or 400 files. Each transferred file remains subject to the 100 KB workspace limit.
- It does not install dependencies, invoke `package.json` scripts, run build commands, or enable network access.
- Output is capped at 16 KB per stream. The disposable sandbox is deleted after each invocation.

This is not a general project execution system. Many real Node projects remain blocked until trusted dependency provisioning is complete. The transfer includes only files explicitly staged or created in the Eve workspace; incomplete file sets may cause tests to fail.


Static validation parses file contents in the trusted application and never executes repository code. It is not a semantic typecheck, build, or test run.

## Dependency manifest inspection

The read-only Node dependency analyzer reads a staged root `package.json` and checks staged text lockfiles. It reports declared package-manager metadata, lockfile consistency, Node engine requirements, bounded dependency declarations, script names, and install lifecycle script names. It does not return script command bodies, resolve dependency graphs, install packages, or execute code. A lockfile not staged in the workspace is reported as unverified, not absent from the repository.

The npm lockfile analyzer supports npm lockfile v2/v3. It reports package counts, tarball source classes, non-default HTTPS origins, integrity metadata shape, linked packages, and install-script flags. It does not download artifacts or verify integrity hashes against package bytes. Lockfiles above the 100 KB staging limit and non-npm lockfile formats are not supported by this analyzer.

## Trusted dependency acquisition

The current dependency-acquisition components are internal libraries only:

- The SRI verifier compares supplied artifact bytes with lockfile integrity metadata using the strongest supported supplied algorithm (SHA-512, SHA-384, SHA-256, then SHA-1). It uses constant-time digest comparison, marks SHA-1-only verification as weak, and rejects buffers larger than 50 MiB. Callers must enforce a streaming limit before buffering.
- The lockfile selector derives one package's tarball URL and SRI metadata from an exact package key in an npm v2/v3 lockfile.
- The fixed-origin downloader accepts only the default HTTPS npm registry origin, omits credentials, rejects redirects, enforces a 50 MiB streaming cap and 30-second abortable timeout, and verifies SRI before returning bytes.
- The immutable-lockfile broker fetches the root `package-lock.json` itself through the fixed-host GitHub adapter at a full commit SHA, verifies repository/path/ref/size provenance, selects the package entry, invokes the downloader, and independently verifies returned bytes.

The broker returns bytes only to trusted server-side callers. It is not exposed as an agent tool, does not transfer bytes into the sandbox, and does not extract or install packages. It has no per-session concurrency budget.

The read-only `plan_npm_dependencies` tool fetches root package.json and package-lock.json at the same immutable commit and creates a plan bound to the repository, commit, and both file digests. It supports npm lockfile v2/v3 and exact npm major.minor.patch package-manager pins. It caps the graph at 100 package entries, rejects linked packages, missing/malformed/SHA-1-only integrity, non-default registry origins, and unresolved tarballs, and reports lifecycle-script flags. It does not download artifacts or install anything; integrity metadata is syntax/algorithm/length checked only, and no artifact bytes are verified. The plan identifier is consumed by a separate acquisition tool that displays the immutable target and package list and requires fresh Eve human approval on every call.

Dependency acquisition and installation are exposed only through separate Eve tools with fresh human approval on every call. They remain prototype capabilities, not generally available execution: live hosted verification, durable artifact storage, exact npm CLI provisioning, end-to-end provenance review, and account-level concurrency/spend controls remain release blockers.

The v3 offline-lockfile transformer has a CI integration test proving that a locally staged tarball can be installed with `npm ci --offline --ignore-scripts` and that a package postinstall script does not run. The approval-gated `install_npm_dependencies` tool now uses this mechanism after verifying a complete artifact snapshot and workspace source plan. It has not been verified in a live hosted microVM. See `docs/DEPENDENCY_INSTALL_DESIGN.md` for remaining toolchain, approval-flow, storage, and multi-user blockers.

The internal `acquireNpmDependencyBundle` coordinator recomputes the immutable plan, downloads one package at a time, independently verifies SRI, and calls an injected transaction to stage each artifact and return isolated archive-preflight metadata. It enforces 200 MiB compressed and 500 MiB expanded aggregate budgets, checks package identity, and rolls back pre-commit failures. The Vercel transaction adapter and approval-wrapped Eve acquisition tool are implemented and CI-verified. Cancellation is forwarded into sandbox creation, setup, file writes, preflight command/output collection, and snapshot creation. This does not make the acquisition idempotent across workflow replay: a snapshot can still be committed before its reference is durably recorded. No live hosted end-to-end acquisition path has been verified.

The trusted npm archive preflight uses `tar@8.1.12` to enumerate entries without extraction. Gzip is decompressed through a bounded stream before parsing; the preflight rejects oversized expansion, excessive decompression ratio, unsafe paths, duplicate/case-colliding paths, links, special files, and unsupported entry layouts. It reads only the bounded `package/package.json` to report package name/version for comparison with lockfile metadata. Archive bytes are staged only inside the disposable deny-network microVM for preflight; they are never extracted into a filesystem tree during preflight.

Before dependency provisioning, the system must separately validate the transitive dependency graph, platform-specific artifacts, and lifecycle behavior. Untrusted project code must never receive registry credentials or unrestricted network access.

Before expanding command support:
- Design safe verified artifact storage and transfer into disposable isolated execution sandboxes, with approval and quotas for package acquisition.
- Pin runtimes and dependency artifacts; keep install lifecycle scripts disabled.
- Add account-level concurrency and spend budgets; Vercel provides per-sandbox CPU/memory and runtime limits, while disk is provisioned as an isolated 64 GB ephemeral volume.
- Complete independent security review and live hosted sandbox verification before enabling dependency installation or broader build commands.

## Concurrency and replay safety

Eve session state is durable per session, but it is not a transactional coordination service. The workspace revision counter is useful for detecting ordinary stale approvals; it is not a mutex and cannot fence overlapping workflow attempts. Model instructions require one workspace mutation at a time and prohibit starting tests while a mutation is active, but this is not a correctness boundary. Eve documents that a workflow world may redeliver a step while an earlier attempt is still running and that interrupted tool side effects may repeat. Any future write-capable or execution workflow must use stable operation IDs and a durable transactional coordination mechanism with lease expiry and fencing tokens. Until that exists, live concurrent execution remains disabled.

## Recovery and change control

- Preserve the inspected base commit SHA as the recovery anchor.
- Use the Eve session sandbox only for file staging/editing; use the disposable microVM only for the fixed Node test command.
- Do not push or mutate GitHub in the first implementation.
- Require a human-reviewed diff before any later write-capable stage.
- A later GitHub write tool must independently enforce authorization, approval bound to exact repository/ref/diff, idempotency, and recovery checks. Model classification is never authorization.

## Network policy

Set deny-all on network-capable providers at the environment configuration boundary. Do not rely only on a model-controlled per-call choice. If package installation or repository transfer requires network access, stop and design a narrowly scoped, separately reviewed allow-list or trusted-runtime transfer path. Do not use allow-all for untrusted source execution.

## Cost and lifecycle

Use one vCPU for hosted Vercel sandboxes, short command timeouts, and Eve's session lifecycle. Avoid unnecessary long-running processes. Report sandbox usage limits before enabling recurring or long-running work. Eve's sandbox persists across turns within a session and is cleaned up by Eve when that session ends; this is not a per-tool disposable VM.

## Acceptance criteria

- [x] Configure Eve's native sandbox provider with deny-all network for Vercel Sandbox.
- [x] Document local fallback behavior; just-bash is not a full Linux execution environment.
- [x] Add scoped workspace file read/write tools using `ctx.getSandbox()`.
- [x] Reject traversal, absolute paths, backslashes, control characters, invalid segments, NUL-containing text, and oversized content.
- [x] Measure aggregate workspace usage and fail closed above 20 MB or 400 files per repository workspace.
- [ ] Replace best-effort aggregate checks with concurrency-safe, provider-enforced quotas before public multi-user release.
- [ ] Live verification that no credentials are passed to the sandbox.
- [x] Unit-test path validation, staging safety, diff review, and mocked sandbox tool contracts.
- [x] Add static syntax validation for JavaScript, TypeScript, and JSON without executing repository code.
- [x] Add per-invocation disposable Vercel microVM execution that receives only selected repository working files, with no baseline or sibling workspace access.
- [x] Reintroduce dependency-free Node test discovery in the disposable microVM.
- [x] Add an always-approval-gated `acquire_npm_dependency_bundle` tool and `install_npm_dependencies` tool around the snapshot-backed offline npm workflow. They are CI-verified but have not been live-hosted-verified.
- [ ] Provision the exact npm CLI version required by each project and integrate native every-call approval before enabling dependency-bearing execution.
- [ ] Verify isolated per-repository test execution in a live hosted Eve session.
- [ ] Design safe dependency provisioning before supporting general project builds and third-party test frameworks.
- [ ] Complete independent security review.
- [x] Preserve source-baseline integrity in trusted session state and return bounded unified diffs for human review; do not push or merge.
- [ ] Human approval remains required before any external mutation.
