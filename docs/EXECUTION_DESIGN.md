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
- Stage regular UTF-8 files only; reject symlinks, submodules, and binary content.
- Do not expose arbitrary filesystem paths or host filesystem access.

## Execution contract

The workspace currently exposes scoped file reads/writes, immutable-commit staging, protected original baselines, bounded unified-diff review, and static syntax validation for JavaScript, TypeScript, and JSON. Static validation parses file contents in the trusted application and never executes repository code. It is not a semantic typecheck, build, or test run.

Terminal execution beyond fixed read-only operations remains disabled and, when introduced, must:
- Use fixed, server-side command templates selected from an enum, not model-supplied shell strings.
- Validate every argument and repository path.
- Enforce per-command and total wall-clock limits.
- Cap stdout/stderr before returning data to the model.
- Check observed exit codes; a command succeeds only when the exit code is zero.
- Pass Eve's cancellation signal through when the sandbox API supports it.
- Treat repository files and command output as untrusted content.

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
- [ ] Verify local fallback behavior is accurately documented; just-bash is not a full Linux execution environment.
- [x] Add scoped workspace file read/write tools using `ctx.getSandbox()`.
- [x] Reject traversal, absolute paths, backslashes, control characters, invalid segments, NUL-containing text, and oversized content.
- [x] Measure aggregate workspace usage and fail closed above 20 MB or 400 files per repository workspace.
- [ ] Replace best-effort aggregate checks with concurrency-safe, provider-enforced quotas before public multi-user release.
- [ ] No credentials are passed to the sandbox.
- [x] Unit-test path validation, staging safety, diff review, and mocked sandbox tool contracts.
- [x] Add static syntax validation for JavaScript, TypeScript, and JSON without executing repository code.
- [ ] Add fixed-command validation tools only in a later increment.
- [ ] Enforce timeouts, output limits, exit-code checks, and cancellation for terminal execution.
- [x] Preserve protected source baselines and return bounded unified diffs for human review; do not push or merge.
- [x] CI typecheck, all 57 unit tests, and Eve build pass.
- [ ] Independent security review finds no credential, network, or host-runtime escape path.
- [ ] Human approval remains required before any external mutation.
