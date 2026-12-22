# Security Model

## Assumptions
- The model can be mistaken or manipulated by prompt injection.
- Repository files, READMEs, issues, logs, dependencies, and tool output are untrusted.
- Credentials are high-value secrets and must not enter prompts or logs.
- Generated or checked-out code is untrusted executable content.

## Controls
- Least-privilege credentials scoped to repository and operation.
- Separate read-only and write-capable tools.
- Isolated sandbox for untrusted source code execution.
- No production credentials in development sessions.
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

## Current boundary
The agent exposes planning, validation, and read-only GitHub inspection tools only. It does not expose arbitrary shell, filesystem mutation, Git writes, secrets, database mutation, or deployment.


## Planned sandbox boundary (design only)

Phase 3 requires generated or repository-provided code to run in a separate Vercel Sandbox Firecracker microVM, never in the Eve application runtime.

- Default to `networkPolicy: "deny-all"`; no broad outbound network access.
- Use `persistent: false`, one vCPU, and a short execution timeout.
- Never place GitHub, Vercel, model-provider, or production credentials in the VM.
- Pin public repository input to a validated immutable commit SHA.
- Enforce a server-side command allow-list, argument validation, wall-clock limits, and output caps.
- Check every command's exit code; SDK resolution alone does not mean command success.
- Stop the sandbox on success, failure, timeout, and cancellation.
- Return bounded evidence and a reviewable diff. No automatic push, merge, or deploy.
- If repository staging requires weakening deny-all network policy, stop until a safe transfer design exists.
- Defer private repository execution until credential brokering keeps secrets outside the VM.

Sandbox execution remains design-only. No sandbox tools or external write capabilities are enabled.
