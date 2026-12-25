# ADR-0005: OpenHands as the remote coding-agent execution boundary

- Status: Accepted for a non-billable integration spike; no runtime is enabled.
- Date: 2026-12-24
- Supersedes: Runtime selection in ADR-0004. ADR-0004 remains the security baseline for OpenCode as a possible engine.

## Decision

Evaluate the OpenHands Software Agent SDK and Agent Server as the preferred remote coding-agent integration boundary. Keep OpenCode as a selectable execution engine candidate, preferably through OpenHands' Agent Client Protocol (ACP) support, rather than embedding a second agent loop directly in Engineering Director.

This is a staged technical decision, not authorization to provision an Agent Server, launch a sandbox, configure provider credentials, or incur inference or infrastructure charges.

## Why OpenHands first

The Software Agent SDK provides Python, TypeScript, REST, and WebSocket interfaces for code agents and remote workspaces. The Agent Server exposes conversations, tools, workspaces, and events through a remote API. This maps more directly to Engineering Director's existing control-plane / execution-plane boundary than an in-process CLI integration.

OpenHands documents an ACP path for external coding agents including OpenCode. In that arrangement, Agent Server starts the selected CLI as a subprocess and relays turns/events; the external agent manages its own model/tool loop. This offers a potential way to retain OpenCode's coding behavior while using a documented remote execution API.

The OpenHands Software Agent SDK repository is MIT-licensed. OpenCode is also MIT-licensed. Each dependency and bundled component must still be checked at the exact pinned version before distribution.

## Product fit

Engineering Director remains the control plane:
- Owns the primary user-facing chat, intent, plan, progress, and final explanation.
- Owns identity, tenant/workspace authorization, immutable repository revision selection, and task provenance.
- Owns approval policy, workflow lifecycle, cancellation, audit history, spend controls, and result verification.
- Reviews returned diffs before any GitHub write, merge, or deployment.

OpenHands Agent Server is a remote execution boundary:
- Hosts a task-scoped coding conversation and streams execution events.
- Runs in a disposable, isolated environment.
- Receives only the task-specific workspace snapshot and approved task prompt.
- Returns events, results, and workspace changes for Engineering Director to validate.

OpenCode may be selected as an ACP subprocess inside that boundary after compatibility and isolation tests. Do not give it independent control-plane authority.

## Authentication and secret handling

OpenHands documents short-lived signed JWT authentication for HTTP API routes using configured public keys. However, WebSocket connections and some workspace/session routes still require the Agent Server session API key; the documented TypeScript/Python clients do not yet send bearer JWTs for those paths.

Therefore:
- Prefer a short-lived, per-task session key for the initial spike, generated and retained only by the orchestrator and Agent Server runtime.
- Never reuse an application, GitHub, Vercel, Neon, or general provider credential as an Agent Server session key.
- Do not expose Agent Server or its WebSocket directly to the browser. Browser traffic remains routed through authenticated Engineering Director endpoints.
- Bind each server instance and credential to one task and one isolated workspace; revoke access and destroy the runtime on completion, cancellation, or timeout.
- Revisit JWT-only orchestration after the supported WebSocket authentication story changes.

## Spend and runtime limits

OpenHands supports a per-conversation USD budget through max_budget_per_run and exposes model usage metrics. These are useful secondary controls, not a substitute for provider-side spending limits or Engineering Director's own accounting.

Any metered integration must require:
- Explicit operator enablement.
- A dedicated provider credential with a provider-side hard spend limit.
- A finite per-task budget, token ceiling, duration ceiling, concurrency ceiling, and output ceiling.
- Fail-closed behavior when usage cannot be measured or the runtime loses contact with the orchestrator.
- No automatic model/provider fallback.

The existing Qwen/OpenRouter route remains disabled until its separate credential and spend cap are configured and explicitly approved. This ADR authorizes no model requests.

## Isolation requirements

The current generic execution contract requests deny-all networking. Do not weaken it globally.

The OpenHands integration needs a separate typed execution profile that can express an exact egress allowlist. It must not start until the active sandbox provider can enforce that policy. A hostname allowlist is not a spending limit and does not prevent requests to arbitrary paths on an allowed host.

The initial runtime must:
- Run in an ephemeral, per-task microVM/container with no shared tenant filesystem.
- Receive only the authorized immutable workspace snapshot, never an arbitrary repository URL or the original repository checkout.
- Have no application credentials or broad GitHub/Vercel/Neon/Render access.
- Reach only the configured model endpoint and other explicitly approved task dependencies.
- Use short-lived authenticated server access, bounded ports, and no public unauthenticated endpoint.
- Enforce command, wall-clock, memory/CPU, output, attachment, and concurrency limits.
- Preserve task ID, runtime ID, OpenHands version, optional ACP engine/version, model/provider ID, and source commit SHA in audit metadata without logging credentials.
- Be destroyed reliably on completion, timeout, or cancellation.

## Why the other image entries are not core integrations

| Resource | Assessment | Decision |
|---|---|---|
| OpenCode | Focused coding agent with MIT license; its own security policy says it does not sandbox itself. | Keep as a candidate engine behind an isolated runtime, potentially via ACP. |
| OpenHands | Remote agent SDK/server with REST/WebSocket APIs, workspace abstraction, event streaming, and ACP support. | Preferred integration boundary for the next spike. |
| Open WebUI | Self-hosted model/agent UI with OpenAI-compatible API and ACP support. It is another user-facing AI interface, not an execution boundary. Its current license includes a branding protection clause for some redistributions. | Do not embed in the product chat. Consider only as an optional internal model test console. |
| OpenWhispr | MIT-licensed cross-platform dictation, transcription, and notes app with local/cloud processing and API/MCP capabilities. It is a separate desktop/mobile application, not a drop-in web chat component. | Revisit as an optional voice-input integration after the core chat and accessibility requirements are stable. Do not make it a dependency. |
| Open Notebook | A separate research/knowledge workspace. Its value overlaps with future project knowledge and source-grounded research capabilities. | Defer; first improve native project knowledge, file retrieval, and citations. |
| OpenBot | The image's label is ambiguous and does not identify a specific repository or product. | No integration decision until the exact project is identified. |
| OpenDesign | The name is ambiguous and could refer to multiple unrelated projects. | No integration decision until the exact project is identified. |
| OpenCut | A video editor is not central to the current developer-agent product. | Do not integrate. |
| Meetily | Meeting transcription/notes could support future meeting-to-task workflows, but it adds recording consent, retention, and privacy requirements. | Defer until there is a defined meeting-to-engineering workflow. |
| OpenSEO | SEO tooling is not relevant to the core engineering-agent workflow. | Do not integrate. |
| OpenTag | The image does not provide enough context to identify the exact project or a relevant product capability. | No integration decision until verified. |

## Current repository implementation

The first non-billable adapter foundation now exists in `src/sandbox/openhands-execution-adapter.ts` with mocked tests in `src/sandbox/openhands-execution-adapter.test.ts`.

It currently provides:
- Exact HTTPS-origin validation and server-side session-key authentication using the documented `X-Session-API-Key` header.
- Explicit opt-in, fixed `/workspace` Docker execution workspace, preconfigured agent profile selection, `AlwaysConfirm`, and bounded per-run budget/iteration settings.
- Conversation creation, bounded prompt submission, status lookup, paginated event reads, pause/cancel, archive, and delete operations.
- Redirect rejection, response-size limits, strict conversation-ID validation, and abort-signal support.

This is a REST client foundation only. It does not provision or start an Agent Server, create a Vercel Sandbox, upload a workspace, select/configure a model, execute a coding task, or route user approvals. It is not wired into the product's execution provider. The runtime feature flag remains disabled, and no credentials or live requests have been configured. The current adapter uses the documented Agent Server REST API and must be compatibility-tested against a pinned Agent Server release before runtime integration.

## Implementation phases

### Phase 0: non-billable compatibility spike
- Pin and review the OpenHands SDK/Agent Server version and its exact license.
- Verify the TypeScript client API, REST/WebSocket lifecycle, event schema, workspace transfer, cancellation, and cleanup.
- Verify whether the existing Vercel Sandbox provider can enforce the required exact egress policy. If not, do not launch a live runtime.
- Verify OpenCode ACP compatibility and the location/handling of its provider credentials.
- Build mocked contract tests only. No sandbox provisioning, provider credentials, or inference.

### Phase 1: adapter foundation
- Add a dedicated OpenHands execution adapter behind the existing execution-provider seam.
- Keep the existing deny-all execution path unchanged.
- Add tests for authentication, per-task binding, tenant isolation, egress policy, streaming event validation, output limits, cancellation, timeout, cleanup, and immutable revision provenance.
- Ensure OpenHands cannot call product control-plane tools or receive application credentials.

### Phase 2: explicitly approved Preview test
- Use a non-sensitive test repository and a narrowly scoped task.
- Obtain explicit approval before any metered sandbox or model request.
- Use a dedicated, provider-capped key and task-level budget.
- Test OpenHands native agent and OpenCode-through-ACP separately against the existing execution path.
- Verify all acceptance criteria before enabling a Preview feature flag.

### Phase 3: measured rollout
Compare completion rate, patch correctness, tests passed, latency, cost, recovery, and security behavior. Keep engine and model selection independent. Do not make either OpenHands or OpenCode mandatory until it demonstrably improves outcomes.

## Acceptance criteria

The integration is not complete until automated tests and an approved Preview end-to-end run demonstrate:
- Cross-tenant workspace access is impossible.
- No application credentials reach the agent runtime.
- Unapproved network destinations are unreachable.
- Task-level and provider-level spend limits are enforced.
- WebSocket and HTTP access are authenticated and task-scoped.
- Cancellation and timeout terminate the runtime and revoke access.
- Returned diffs are tied to the pinned source revision and revalidated by Engineering Director.
- No repository write, merge, deployment, database migration, or account mutation bypasses existing approvals.
- Existing deny-all execution behavior remains unchanged.

## References

- OpenHands Software Agent SDK: https://github.com/OpenHands/software-agent-sdk
- OpenHands Agent Server documentation: https://docs.openhands.dev/sdk/arch/agent-server
- OpenHands public-key authentication and WebSocket caveat: https://docs.openhands.dev/sdk/guides/agent-server/public-key-auth
- OpenHands usage budgets and metrics: https://docs.openhands.dev/sdk/guides/metrics
- OpenHands ACP support for OpenCode: https://docs.openhands.dev/openhands/usage/agent-canvas/acp-agents
- OpenCode security policy: https://github.com/anomalyco/opencode/blob/dev/SECURITY.md
- OpenCode repository and license: https://github.com/anomalyco/opencode
- OpenWhispr repository and license: https://github.com/OpenWhispr/openwhispr
- Open WebUI API: https://docs.openwebui.com/reference/api/
- Open WebUI license: https://docs.openwebui.com/license/
