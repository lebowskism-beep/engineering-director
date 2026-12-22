# Security Model

## Assumptions
- The model can be mistaken or manipulated by prompt injection.
- Repository files, READMEs, issues, logs, dependencies, and tool output are untrusted.
- Credentials are high-value secrets and must not enter prompts or logs.
- Generated or checked-out code is untrusted executable content.

## Controls
- Least-privilege credentials scoped to repository and operation.
- Separate read-only and write-capable tools.
- Eve session sandbox for scoped project workspace files; project-code execution is disabled until per-repository filesystem isolation is available.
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
- It derives the tarball URL and SRI metadata from that lockfile, invokes the fixed-origin downloader, and independently verifies returned bytes. It returns artifact bytes only to trusted server-side callers; no model-facing tool or sandbox transfer is currently wired.
- The lockfile artifact selector accepts lockfile text and an exact package key, then derives the URL and integrity metadata from that existing entry. The key cannot override either value. It validates npm lockfile v2/v3, package-key structure, the fixed registry origin, and strong integrity metadata.
- The selector does not fetch the lockfile or prove its commit provenance. Only a future trusted broker that fetches the authoritative lockfile itself at an immutable SHA may call it for acquisition.

- The internal single-artifact downloader accepts URL and integrity metadata only as library inputs. It is not exposed as a model-facing tool; a future caller must derive both from an authoritative immutable lockfile in trusted code.
- It pins the default npm registry origin, omits credentials, refuses redirects, enforces a 50 MiB streaming byte cap and 30-second timeout, and verifies SRI before returning bytes.
- It does not transfer bytes to the sandbox, install or extract packages, or authorize a package origin based on model-supplied data.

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
- No project-code execution tool is currently exposed. The previous fixed Node test runner was removed after an audit found that test code could access trusted baseline files and sibling repository workspaces in the shared session sandbox. Network denial alone did not prevent filesystem access.
- Re-enable execution only in a separate per-repository sandbox that receives only the selected project's working files, cannot access trusted Eve session state or sibling workspaces, has no credentials and deny-all egress, and enforces provider-level CPU, memory, disk, process, and time limits.
- No arbitrary shell, Git writes, GitHub writes, secrets, database mutation, or deployment is exposed.

## Current boundary

The agent exposes planning, validation, read-only GitHub inspection, immutable-commit file staging, scoped sandbox workspace file operations, bounded diff review backed by trusted session state, and static syntax validation. Project-code execution is disabled pending per-repository sandbox isolation. It does not expose arbitrary shell, Git writes, GitHub writes, secrets, database mutation, or deployment.
