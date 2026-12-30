# Security Model

## Assumptions
- The model can be mistaken or manipulated by prompt injection.
- Repository files, READMEs, issues, logs, dependencies, and tool output are untrusted.
- Credentials are high-value secrets and must not enter prompts or logs.
- Generated or checked-out code is untrusted executable content.

## Controls
- Least-privilege credentials scoped to repository and operation.
- Separate read-only and write-capable tools.
- Eve session sandbox for scoped file staging/editing, plus disposable Vercel microVMs for fixed dependency-free Node tests and the separately approved offline npm install/test workflow.
- No production credentials in development sessions or sandbox environments.
- Explicit approval for consequential actions.
- Deterministic tool-argument and target validation.
- Audit records for actions, approvals, and results.
- Bounded retries and stop conditions.
- Secret redaction before data reaches model context or logs.
- GitHub adapter uses fixed `api.github.com` endpoints, HTTPS, GET-only requests, bounded response sizes, strict repository/path validation, and no caller-controlled hostnames.

## Critical enforcement rule

The action classifier in Phase 1 is an advisory planning tool, not an authorization boundary. A model-facing result of `allow` must never authorize a side effect.

Before any side-effecting tools are introduced:
- Enforce policy inside trusted server-side tool code.
- Resolve environment, repository ownership, and target risk from trusted connector/runtime metadata, not model-supplied booleans.
- Verify recovery from observable Git/backup state rather than accepting a model assertion.
- Bind approval to the exact action parameters and target.
- Use the framework's human approval mechanism before execution.
- Re-check authorization immediately before the side effect.

## GitHub read-only boundary
- Public repositories can be inspected without credentials.
- For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` as a fine-grained token with repository Metadata: read-only and Contents: read-only permissions, restricted to intended repositories.
- Never use a classic token with broad account scope for this integration.
- The adapter sends only GET requests to fixed GitHub API endpoints, omits the Authorization header when no token is configured, and does not expose tokens in tool results.
- Repository metadata and directory entries are limited to 1 MB API responses; directory listings return at most 100 entries.
- File reads are limited to UTF-8 text files no larger than 100 KB.
- Path traversal, absolute paths, backslashes, control characters, and invalid path segments are rejected.
- No branch, commit, file, issue, pull request, workflow, or deployment mutation is exposed.
- The dependency-manifest analyzer reads only staged Node `package.json` and known text lockfiles. It bounds returned dependency/script metadata, never returns script command bodies, and never installs packages or executes lifecycle scripts. Manifest data remains untrusted.
- The npm lockfile analyzer supports npm lockfile v2/v3 only. It inspects staged tarball URL classes, non-default HTTPS origins and ports, integrity metadata base64 encoding and algorithm-specific digest length, linked packages, and install-script flags. It does not download artifacts or verify integrity hashes against package bytes. A default npm registry URL or syntactically valid integrity field is not a trust decision.
- The npm artifact integrity verifier accepts already-supplied bytes and SRI metadata, computes the strongest supported digest, and compares digests using a constant-time comparison. SHA-1-only integrity is marked weak; a stronger supplied digest takes precedence. It rejects inputs above 50 MiB, but callers must enforce a streaming limit before buffering. It performs no network access, source authorization, package installation, or lifecycle execution.

## Dependency acquisition implementation boundary

- The internal broker reads package-lock.json itself through the fixed-host GitHub adapter at a full immutable commit SHA. It verifies the returned repository, path, ref, and content size before selecting the package entry.
- It derives the tarball URL and SRI metadata from that lockfile, invokes the fixed-origin downloader, and independently verifies returned bytes. It returns artifact bytes only to trusted server-side callers. The separate graph-acquisition coordinator passes independently verified bytes to the deny-network Vercel Sandbox transaction adapter; no model-facing tool invokes this path.
- The lockfile artifact selector accepts lockfile text and an exact package key, then derives the URL and integrity metadata from that existing entry. The key cannot override either value. It validates npm lockfile v2/v3, package-key structure, the fixed registry origin, and strong integrity metadata.
- The selector does not fetch the lockfile or prove its commit provenance. Only a future trusted broker that fetches the authoritative lockfile itself at an immutable SHA may call it for acquisition.

- The internal single-artifact downloader accepts URL and integrity metadata only as library inputs. It is not exposed as a model-facing tool; a future caller must derive both from an authoritative immutable lockfile in trusted code.
- It pins the default npm registry origin, omits credentials, refuses redirects, enforces a 50 MiB streaming byte cap and 30-second timeout, and verifies SRI before returning bytes.
- It does not transfer bytes to the sandbox, install or extract packages, or authorize a package origin based on model-supplied data.
- The read-only `plan_npm_dependencies` tool fetches package.json and package-lock.json from the same immutable commit, validates an exact npm version pin, all package entries, fixed registry origins, strong SRI metadata format, and a 100-package cap. Artifact bytes are not downloaded or verified. Its deterministic plan ID binds the repository, commit, and both file digests. It reports lifecycle scripts but does not download or install packages; the separate acquisition tool requires fresh human approval before downloading or staging package artifacts.
- The offline npm lockfile transformer supports v3 only. It accepts a complete set of package-key/SHA-256 references, revalidates each original entry, and changes only `resolved` fields in a disposable copy to deterministic local `file:` paths. It does not verify artifact bytes itself; callers must pass references from the trusted verifier and stage matching bytes. It is not exposed as an agent tool.
- The npm tarball preflight uses pinned `tar@8.1.12` only to enumerate archive entries; it never extracts files. It first performs bounded gzip decompression, caps expanded bytes and decompression ratio, then validates entry count, file sizes, package-root paths, path depth/length, duplicates and parent conflicts. It accepts only regular files/directories and rejects links and special files. It parses the bounded `package/package.json` identity so the current acquisition adapter can compare the tarball name/version to the immutable lockfile. It is an inspection gate, not a malware scanner or guarantee that package contents are safe. Because archive parsing processes untrusted bytes, the acquisition adapter invokes this preflight inside a disposable isolated microVM with no credentials or network, not in the trusted Eve application process.
- The internal npm graph-acquisition coordinator recomputes the source-bound plan from package.json/package-lock.json at the same immutable commit and requires an exact plan-ID match before opening a transaction. It downloads sequentially, independently verifies each artifact's SRI bytes, and accepts a preflight report only when archive SHA-256, compressed size, package name, and package version match the selected lockfile entry. The Vercel Sandbox transaction adapter transfers and parses artifacts inside a fresh disposable microVM with deny-all network, no credentials, one vCPU, and a bounded session timeout; the trusted app process does not parse archive bytes. It stores content-addressed tarballs and package metadata in a snapshot, and enforces compressed and expanded aggregate budgets before commit. The adapter is CI-verified but has not been exercised against a live hosted microVM. Snapshot retention is provider-managed and temporary, not a durable artifact registry. The coordinator and installer core functions are not authorization mechanisms. Separate Eve tool wrappers invoke acquisition and installation only after a fresh human approval on every call; the wrappers revalidate session-scoped plan and bundle state. The installer restores the snapshot into a second fresh deny-network microVM, verifies each content-addressed tarball with a fixed `sha256sum` command, checks the exact npm version pin and Node engine range, rewrites only the disposable lockfile, runs `npm ci --offline --ignore-scripts --no-audit --no-fund --no-progress`, and executes only `node --test --test-reporter=dot`. Project tests run as untrusted code inside that VM with no credentials or network. Live end-to-end approval-flow verification, exact npm CLI provisioning, idempotent recovery, lifecycle/garbage collection, end-to-end workspace provenance verification and account-level budgets remain required.

## Eve sandbox boundary
- Authored tools access the current session sandbox through `ctx.getSandbox()`; they do not run generated code in the Eve application runtime.
- Eve owns the per-session sandbox lifecycle. Tools must not stop it after an individual call.
- The Vercel Sandbox provider is configured with `networkPolicy: "deny-all"`; do not enable broad egress for convenience.
- Local just-bash fallback is a constrained interpreter, not a full Linux VM. It does not provide a real package-install/build environment.
- GitHub, Vercel, model-provider, and production credentials stay in the trusted app runtime. Never pass secrets through sandbox environment variables, command arguments, files, or output.
- Workspace paths are repository-scoped and validated against traversal, absolute paths, control characters, reserved metadata paths, and invalid segments.
- Workspace tools accept text only and cap writes and reads at 100 KB. The current tools do not stage symlinks, submodules, or binary files.
- Workspace writes and staging check aggregate repository workspace usage against 20 MB and 400 files, failing closed when measurement fails. These checks are best-effort and can race under concurrent tool calls; they are not a hard multi-tenant resource-isolation boundary.
- Repository staging fetches through the trusted GitHub adapter at a full 40-character commit SHA. The optional read-only token is used only in the trusted runtime and is never passed into the sandbox.
- Staging stores only a SHA-256 digest, size, and immutable commit SHA in trusted Eve session state. Original content is re-fetched from GitHub for diff review and verified against that metadata; no baseline file exists in the executable workspace.
- Diff review uses a fixed `diff -u` command with validated, shell-quoted paths; output is capped at 220 KB. It does not accept model-supplied shell commands.
- The dependency-free and dependency-enabled project-code execution tools both create fresh disposable Vercel microVMs and require human approval for every invocation. The dependency-enabled tool transfers only the selected repository's registered working files; trusted baselines and sibling workspaces remain in the Eve session sandbox. Approval prompts and tool wiring are CI-verified, but live hosted approval/microVM behavior remains unverified.
- Each microVM uses `persistent: false`, deny-all network egress, no credentials or environment secrets, one vCPU (2 GB memory), a 60-second sandbox timeout, and a 30-second command timeout. Vercel provisions 64 GB of ephemeral disk per sandbox; the disk is isolated to that microVM and is not a configurable per-run quota.
- The dependency-free runner executes only `node --test --test-reporter=dot`, caps stdout/stderr at 16 KB each, forwards cancellation, and deletes the sandbox after the invocation. It blocks known credential-bearing paths before reading their contents and high-confidence credential patterns before transfer, dependency-bearing package manifests, unsupported test layouts, and oversized workspaces.
- The internal dependency-enabled runner restores only a verified bundle snapshot, transfers only the selected repository's registered working files, rechecks source hashes and every artifact digest, then runs the fixed offline npm install and Node test commands. It sets `npm_config_offline=true`, `npm_config_ignore_scripts=true`, `NPM_CONFIG_USERCONFIG=/dev/null`, denies all network egress, and exposes no credentials. It refuses pre-existing `node_modules`, `.npmrc`, known secret paths, high-confidence credential patterns, and toolchain mismatches. The model can invoke it only through the separate every-call approval-gated Eve tool wrapper; live hosted execution has not been verified.
- These path and high-confidence token checks are not a general secret scanner. Do not stage credentials or secret-bearing files. The runner does not install dependencies, run package scripts, build projects, or enable network access.
- General availability of agent-facing dependency-bearing execution remains blocked until exact npm toolchain provisioning, live approval-flow verification, workspace/baseline provenance integration, durable bundle lifecycle, account-level concurrency/spend budgets, independent security review, and live hosted verification are complete.
- No arbitrary shell, Git writes, GitHub writes, secrets, database mutation, or deployment is exposed.

## Current boundary

The agent exposes planning, validation, read-only GitHub inspection, immutable-commit file staging, scoped session workspace operations, bounded diff review backed by trusted session state, static syntax validation, and two narrowly scoped execution workflows: dependency-free Node tests and approval-gated offline npm installation followed by Node tests. It does not expose arbitrary shell, user-defined package scripts, general builds, Git writes, GitHub writes, secrets, database mutation, or deployment.
