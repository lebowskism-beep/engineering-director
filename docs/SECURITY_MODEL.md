# Security Model

## Assumptions
- The model can be mistaken or manipulated by prompt injection.
- Repository files, READMEs, issues, logs, dependencies, and tool output are untrusted.
- Credentials are high-value secrets and must not enter prompts or logs.
- Generated or checked-out code is untrusted executable content.

## Controls
- Least-privilege credentials scoped to repository and operation.
- Separate read-only and write-capable tools.
- Isolated sandbox for project code execution.
- No production credentials in development sessions.
- Explicit approval for consequential actions.
- Deterministic tool-argument and target validation.
- Audit records for actions, approvals, and results.
- Bounded retries and stop conditions.
- Secret redaction before data reaches model context or logs.

## Critical enforcement rule
The action classifier in Phase 1 is an advisory planning tool, not an authorization boundary. A model-facing result of `allow` must never authorize a side effect.

Before any side-effecting tools are introduced:
- Enforce policy inside trusted server-side tool code.
- Resolve environment, repository ownership, and target risk from trusted connector/runtime metadata, not model-supplied booleans.
- Verify recovery from observable Git/backup state rather than accepting a model assertion.
- Bind approval to the exact action parameters and target.
- Use the framework's human approval mechanism before execution.
- Re-check authorization immediately before the side effect.

## Current boundary
Phase 1 exposes planning and validation tools only. It does not expose arbitrary shell, filesystem mutation, Git writes, secrets, database mutation, or deployment.
