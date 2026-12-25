# ADR-0004: OpenCode as an isolated coding execution engine

- Status: Superseded for runtime selection by ADR-0005. OpenCode remains an approved candidate execution engine behind the isolated adapter; runtime integration is not enabled.
- Date: 2026-12-24
- Scope: Preview-first; no Production rollout.

## Context

Engineering Director already owns user intent, engineering plans, tenant/workspace authorization, approval policy, durable workflow state, repository provenance, and result verification. Its execution layer currently uses a provider-neutral sandbox contract with a Vercel Sandbox adapter. The current disposable test path intentionally uses deny-all egress and must remain unchanged.

OpenCode is an MIT-licensed, model-agnostic coding agent. Its CLI/server exposes session and prompt APIs, and its supported provider configuration can connect to multiple hosted model providers. Vercel documents running OpenCode inside a dedicated Sandbox microVM with restricted egress.

## Decision

Evaluate OpenCode as a replaceable coding-execution adapter running inside a disposable Vercel Sandbox microVM. Do not embed the OpenCode agent loop in the Next.js application process and do not give it direct authority over Engineering Director's approval, tenancy, or deployment systems.

Engineering Director remains the control plane. OpenCode is an execution engine for bounded repository tasks.

### Responsibility boundary

Engineering Director retains:
- User-facing chat, intent interpretation, task planning, and status.
- Authentication, tenant/workspace membership checks, and repository authorization.
- Selection of the immutable repository revision and approved workspace snapshot.
- Approval classification and explicit user approval for dependency installation, network access, external writes, deployments, and other consequential actions.
- Workflow lifecycle, cancellation, audit events, output limits, usage accounting, and final verification.
- Review of returned diffs before any GitHub write or deployment.

OpenCode may:
- Inspect and edit only the task's isolated workspace snapshot.
- Run bounded commands and tests allowed by the sandbox policy.
- Return structured progress, tool activity, a final response, and a workspace diff.

OpenCode must not:
- Receive Neon, GitHub, Vercel, Render, or application service credentials.
- Choose or bypass tenant/workspace authorization.
- merge pull requests, push commits, deploy, migrate databases, or change account settings.
- Treat its own tool permissions as a substitute for Engineering Director approval.
- access sibling workspaces or the original repository checkout.

## Proposed execution flow

1. Engineering Director authorizes the user and workspace, pins the repository commit, and creates a task-specific workspace snapshot using the existing provenance controls.
2. A dedicated, ephemeral Vercel Sandbox microVM starts with a bounded timeout, one vCPU initially, no application credentials, and only the files required for the task.
3. OpenCode runs inside that microVM. The server is bound to the sandbox interface only when a port is required; the port is protected with a per-run high-entropy Basic Auth secret and is never exposed directly to the browser as an unauthenticated endpoint.
4. Model egress is restricted to the exact configured provider host. Prefer Vercel Sandbox credential brokering when available. If unavailable on the active plan, any provider credential used inside the microVM must be a dedicated, low-limit, task-scoped key; it must never be the general application key.
5. OpenCode receives a narrowly scoped task prompt, approved model identifier, and bounded tool configuration. No secrets or unrelated user data are included.
6. Engineering Director collects the final response and diff, enforces output and duration limits, destroys the microVM, and runs its own provenance and validation checks.
7. The returned diff is presented for review. Existing approval rules remain authoritative before repository writes, dependency installs, or deployment actions.

## Model/provider strategy

Keep model selection separate from the coding engine. The first integration spike may use the existing OpenRouter-hosted Qwen candidate, but the OpenCode adapter must accept a reviewed provider/model configuration rather than hard-code Qwen or OpenRouter.

No automatic fallback between providers. Every metered route must have:
- An explicit operator feature flag.
- A dedicated server-side credential.
- A provider-side spend cap.
- Per-task token, duration, and concurrency limits.
- Usage capture and a fail-closed behavior when usage cannot be measured.

The Qwen hosted route remains disabled until the dedicated key and spend cap are configured and explicitly approved. No inference requests are part of this ADR.

## Security constraints

- Preserve the current deny-all sandbox path for static checks and tests. OpenCode gets a separate execution profile with an explicit egress allowlist.
- Never pass application secrets through sandbox environment variables, command arguments, files, or OpenCode config.
- Restrict outbound traffic to the selected model endpoint only. Do not permit broad Internet access after bootstrap.
- A hostname allowlist does not restrict API methods or model spend. Provider-side budgets and application-level limits remain mandatory.
- Treat the OpenCode server URL as public infrastructure. Require Basic Auth, short lifetimes, per-run isolation, no browser exposure by default, and authenticated backend-to-sandbox communication.
- Do not clone arbitrary user-supplied repository URLs inside the sandbox. Transfer only the authorized immutable snapshot produced by the existing repository workflow.
- Do not mount persistent shared storage or reuse a workspace across tenants.
- Bound prompts, attachments, command timeouts, logs, returned diffs, and total sandbox lifetime.
- Record the OpenCode version, model/provider ID, pinned repository SHA, sandbox ID, and task/run ID in audit metadata. Never log credentials or raw authorization headers.

## Integration shape

Create a dedicated adapter behind the existing execution-provider seam rather than adding OpenCode calls to agent tools or route handlers. The adapter will need explicit capabilities not present in the current generic contract:
- A restricted-egress policy with exact allowed hostnames.
- Optional credential brokering or an explicitly scoped credential channel.
- Controlled server port exposure and authenticated backend requests.
- A lifecycle that can install/start OpenCode, submit a prompt, stream events, collect the final diff, and reliably destroy the sandbox.

The existing generic execution contract currently requests deny-all networking and does not expose port or network-policy updates. Do not weaken that contract globally to accommodate OpenCode. Add a separate, typed OpenCode sandbox profile and tests for its egress, authentication, cancellation, timeout, and cleanup behavior.

Prefer the OpenCode CLI/server REST API for the first spike. This avoids coupling the product runtime to an SDK package whose current in-process hosting model and runtime requirements need separate compatibility validation. The official SDK can be reconsidered after the CLI/server proof of concept.

## Phased implementation

### Phase 0: research and architecture
- Confirm current OpenCode CLI/server API and MIT license.
- Confirm Vercel Sandbox restricted egress, port behavior, and plan-specific credential brokering.
- Document the control-plane/execution-plane boundary.
- Keep all runtime flags off.

### Phase 1: non-billable adapter foundation
- Add the separate OpenCode sandbox profile and typed adapter contract.
- Add deterministic unit tests with mocked sandbox lifecycle and mocked OpenCode HTTP API.
- Add an offline fixture proving session creation, prompt submission, event handling, diff collection, timeout, cancellation, and cleanup.
- Do not provision a live sandbox or send model requests.

### Phase 2: gated Preview integration
- Require explicit operator enablement and a dedicated capped model key.
- Start with a non-sensitive test repository and a narrow task.
- Verify restricted egress, auth, tenant isolation, cancellation, diff provenance, and cleanup.
- Obtain explicit approval before any metered sandbox or model usage.

### Phase 3: controlled product rollout
- Compare task completion, correctness, latency, token spend, and recovery against the existing agent execution path.
- Keep OpenCode optional and provider-agnostic.
- Enable only after end-to-end security and quality gates pass.

## Acceptance criteria

The integration is not complete until tests and a Preview end-to-end run demonstrate:
- A task cannot read another tenant's workspace or application secrets.
- A task cannot reach any unapproved network destination.
- A task cannot exceed configured model spend, token, duration, output, or concurrency limits.
- A client cannot access another task's OpenCode server.
- Cancellation and timeout stop the sandbox and revoke access.
- Returned changes are tied to the original immutable repository SHA and are revalidated by Engineering Director.
- No GitHub write, merge, deployment, or production mutation occurs without the existing explicit approval.
- The existing deny-all execution and test paths remain unchanged.

## References

- OpenCode repository and MIT license: https://github.com/anomalyco/opencode
- OpenCode provider configuration: https://opencode.ai/docs/providers/
- OpenCode SDK overview: https://opencode.ai/docs/build/sdk
- Vercel guide, Running OpenCode securely with the Vercel Sandbox: https://changelog.vercel.com/kb/guide/running-opencode-securely-with-the-vercel-sandbox
- Vercel Sandbox network policy and credential brokering: https://vercel.com/docs/vercel-sandbox
