# Controlled Execution Design

## Status

The first implementation increment uses Eve's native session sandbox API. No standalone `@vercel/sandbox` SDK dependency is required. No GitHub write, merge, or deployment capability is included.

## Goal

Allow Engineering Director to stage repository files, prepare changes, and run bounded validation in an isolated workspace without giving model-controlled code access to the trusted Eve runtime or credentials.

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

3. **Evidence and review**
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
- These application-level checks are not atomic across concurrent tool calls; public multi-user release requires serialized workspace mutations or a provider-enforced hard quota.
- Preserve staged originals in a reserved baseline directory that model-facing write tools cannot modify.
- Refuse to overwrite pre-existing workspace files, conflicting baselines, or local edits during restaging.
- Stage regular UTF-8 files only; reject symlinks, submodules, and binary files.
- Do not expose arbitrary filesystem paths or host filesystem access.

## Execution contract

The workspace exposes scoped file reads/writes, immutable-commit staging, protected original baselines, bounded unified-diff review, static syntax validation for JavaScript, TypeScript, and JSON, and one restricted hosted test command:
- `run_node_tests` invokes only `node --test --test-reporter=dot` from the validated repository workspace root.
- The command and arguments are authored server-side. The model cannot supply a command, shell fragment, environment, path, or test filter.
- It runs only when `VERCEL === "1"`, because the local just-bash fallback is not a Node.js runtime.
- The command has a 30-second abort timeout and forwards the Eve turn cancellation signal.
- It does not run `package.json` scripts, package-manager commands, dependency installation, or arbitrary shell.
- Test files are untrusted executable code. They run only inside the hosted Vercel Sandbox with deny-all network egress and no trusted credentials.
- Stdout and stderr returned to the model are capped at 16 KB each. The dot reporter reduces routine output; the sandbox still captures output before the tool applies the return cap.
- A zero exit code is required for `passed`; non-zero exit codes are `failed`. Timeout and cancellation are surfaced distinctly.
- This is a narrow first execution capability, not a general build system. It works only when the staged project has Node.js test files and any required dependencies already available in the sandbox. Dependencies are not currently provisioned.

Static validation parses file contents in the trusted application and never executes repository code. It is not a semantic typecheck, build, or test run.

## Dependency manifest inspection

The read-only Node dependency analyzer reads a staged root `package.json` and checks for staged text lockfiles (`package-lock.json`, `npm-shrinkwrap.json`, `pnpm-lock.yaml`, `yarn.lock`, or `bun.lock`). It reports the declared package manager, whether a staged lockfile matches, Node engine requirement, bounded dependency name/version requests, script names, and install lifecycle script names. It does not return script command bodies, execute scripts, parse dependency tarballs, resolve transitive dependencies, or install anything. A lockfile not staged in the workspace is reported as unverified, not absent from the repository. All manifest content is untrusted input. This is inventory for future dependency provisioning, not approval to install.

The read-only npm lockfile analyzer inspects staged `package-lock.json` or `npm-shrinkwrap.json` files using npm lockfile v2/v3 metadata. It reports package counts, resolved tarball source classes, non-default HTTPS origins, missing, malformed, non-canonical, wrong-length, and SHA-1-only effective integrity metadata, local links, and `hasInstallScript` flags. It caps package detail in its report and does not download packages, resolve dependencies, execute code, or compare integrity values with artifact bytes. A syntactically valid integrity field is not proof that the downloaded artifact matches that hash. Lockfiles above the workspace's 100 KB per-file limit cannot currently be staged; legacy v1 and non-npm lockfile formats are not analyzed by this tool.

Before provisioning dependencies, the system must separately validate the lockfile format, exact package versions, registry URLs, integrity hashes against downloaded bytes, transitive dependency graph, platform-specific artifacts, and lifecycle behavior. Dependency acquisition must occur in a trusted broker or artifact service, not by granting untrusted build code network access.
The pure npm artifact verifier can compare already-supplied bytes with SRI metadata using the strongest supplied supported algorithm (SHA-512, SHA-384, SHA-256, then SHA-1). It uses constant-time digest comparison and marks SHA-1 verification as weak. Inputs larger than 50 MiB are rejected. This is only a byte-verification primitive: it makes no network requests, downloads nothing, does not enforce a streaming cap before the caller buffers bytes, and does not authorize an origin or install a package. The caller must apply a streaming byte limit before buffering. The internal trusted downloader now provides a separate single-artifact primitive:A pure npm lockfile selector extracts one package's resolved URL and SRI metadata from a supplied npm v2/v3 lockfile by exact package key. The internal broker now fetches package-lock.json through the fixed-host GitHub adapter at a full immutable commit SHA, verifies repository/path/ref/size provenance, invokes the selector, downloads through the fixed-origin verifier, and independently checks the returned bytes. This broker returns bytes only to trusted server-side code; it is not exposed as a model-facing tool and does not transfer or install packages.

 it accepts only the default HTTPS npm registry origin, rejects redirects, omits credentials, enforces a 50 MiB streaming cap and 30-second abortable timeout, and verifies SRI before returning bytes. It is not exposed as an agent tool, does not fetch the authoritative lockfile, and does not transfer or install packages. Its caller must derive URL and integrity metadata from a trusted immutable-lockfile read.

Before provisioning dependencies, the system must separately validate the lockfile format, exact package versions, registry URLs, integrity hashes against downloaded bytes, transitive dependency graph, platform-specific artifacts, and lifecycle behavior. Dependency acquisition must occur in a trusted broker or artifact service, not by granting untrusted build code network access.

Before expanding command support:
- Design a trusted dependency acquisition and transfer path that does not give untrusted code network access.
- Pin runtimes and dependency artifacts, verify integrity, and disable install lifecycle scripts.
- Add provider-enforced CPU, memory, disk, process-count, and output quotas.
- Complete an independent security review and live hosted sandbox test.

## Recovery and change control

- Preserve the inspected base commit SHA as the recovery anchor.
- Work only inside the Eve session sandbox.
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
- [x] Add a fixed Node.js built-in test command for hosted sandbox sessions.
- [x] Add turn cancellation, a 30-second timeout, and bounded model-visible output to the Node test tool.
- [ ] Verify Node test execution in a live hosted Eve session.
- [ ] Design safe dependency provisioning before supporting general project builds and third-party test frameworks.
- [ ] Complete independent security review.
- [x] Preserve protected source baselines and return bounded unified diffs for human review; do not push or merge.
- [ ] Human approval remains required before any external mutation.
