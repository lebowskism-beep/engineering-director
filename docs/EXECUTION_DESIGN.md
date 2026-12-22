# Controlled Execution Design

## Status

Design only. This document does not add executable sandbox tools, create Vercel resources, deploy the agent, or authorize GitHub writes. Phase 3 implementation must be reviewed and tested on its own feature branch.

## Goal

Allow Engineering Director to inspect a repository, prepare changes in an isolated workspace, run bounded validation, and present a reviewable patch without granting the model direct access to the host runtime or production credentials.

## Proposed architecture

1. **Trusted Eve runtime**
   - Validates repository, ref, requested task, and execution limits.
   - Owns GitHub and Vercel credentials.
   - Creates and controls a sandbox through the official `@vercel/sandbox` SDK.
   - Collects command exit codes, bounded stdout/stderr, and patch metadata.
   - Never forwards secrets into the sandbox.

2. **Isolated sandbox**
   - One task per ephemeral Firecracker microVM.
   - Start with one vCPU, a short timeout, `persistent: false`, and `networkPolicy: "deny-all"`.
   - Contains only the repository snapshot and task-scoped files.
   - Runs commands as the non-root default user.
   - Has no GitHub token, Vercel token, production secret, or application-runtime filesystem access.
   - Is stopped in a `finally` block after execution.

3. **Evidence and review**
   - Every command result records the exact command, exit code, bounded output, and duration.
   - Non-zero exit codes are failures even when the SDK call itself resolves.
   - Generated changes are returned as a bounded unified diff.
   - The agent reports changed files, test results, and limitations.
   - No automatic push, PR creation, merge, or deployment is included in the first execution increment.

## Repository transfer

The first implementation should support public GitHub repositories only. Prefer a pinned commit SHA and a source snapshot. Do not let a model-controlled URL choose an arbitrary source host. If repository acquisition requires network access from the VM, stop and redesign the flow rather than weakening the sandbox network policy.

Private-repository support is deferred until a credential-brokering design is implemented. A GitHub token must never be copied into the VM, command arguments, environment, output, or model context.

## Execution contract

Inputs must be validated with Zod and include:
- Canonical GitHub repository target.
- Immutable commit SHA (not a moving branch name).
- A bounded list of permitted validation commands or a constrained task plan.
- Maximum wall-clock timeout and output size.

The sandbox tool must:
- Reject arbitrary source URLs, shell fragments in structured command arguments, and invalid repository refs.
- Use an allow-listed executable/argument policy for the initial validation stage.
- Enforce per-command and total execution timeouts.
- Cap stdout/stderr and diff size before returning data to the model.
- Treat repository files and command output as untrusted content.
- Stop the sandbox on success, error, cancellation, and timeout.
- Return structured evidence, never a claim that a check passed without an observed zero exit code.

## Recovery and change control

- Preserve the inspected base commit SHA as the recovery anchor.
- Work only in a disposable sandbox workspace.
- Do not push or mutate GitHub in the first implementation.
- Require a human-reviewed diff before any later write-capable stage.
- A later GitHub write tool must independently enforce authorization, approval bound to exact repository/ref/diff, idempotency, and recovery checks. Model classification is never authorization.

## Network policy

Default to `deny-all`. If package installation or repository transfer requires network access, use a narrowly scoped allow-list only after documenting each required hostname and the data that can leave the sandbox. Do not use `allow-all` for untrusted source execution.

## Cost and lifecycle

Use one vCPU, non-persistent sandboxes, short timeouts, and explicit stop/cleanup. Do not keep preview servers or long-lived sandboxes running by default. Report sandbox provisioning or execution costs/limits before enabling recurring or long-running work.

## Acceptance criteria for Phase 3

- [ ] Official SDK dependency and version are pinned and documented.
- [ ] Sandbox creation is isolated, non-persistent, deny-all network, one vCPU, and short-lived by default.
- [ ] No secrets are passed to the sandbox.
- [ ] Repository input is pinned to a validated immutable commit.
- [ ] Command allow-list and argument validation are enforced server-side.
- [ ] Non-zero exit codes are treated as failures.
- [ ] Timeout, cancellation, output limits, and cleanup are tested.
- [ ] Diff output is bounded and cannot trigger a write.
- [ ] Unit tests mock the sandbox boundary; integration test is separately gated.
- [ ] CI typecheck, tests, and Eve build pass.
- [ ] Independent security review finds no credential, network, or host-runtime escape path.
- [ ] Human approval remains required before any external mutation.
