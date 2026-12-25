# ADR-0007: OpenCode with hosted Qwen as the first coding runtime

- Status: Accepted for a gated, non-billable implementation spike. Live inference and sandbox execution remain disabled.
- Date: 2026-12-24
- Supersedes: The preference in ADR-0005 to use OpenHands as the first execution boundary. ADR-0004 remains the security baseline.

## Decision

Prioritize a direct OpenCode CLI runtime using the existing hosted Qwen model route. Run OpenCode inside a disposable Vercel Sandbox Firecracker microVM. Engineering Director remains the control plane and owns user-facing chat, tenant/workspace authorization, approvals, workflow lifecycle, budgets, audit, cancellation, and validation.

OpenHands remains an optional future execution boundary. It is not required for the first Qwen + OpenCode milestone.

## Model and CLI

- Coding engine: OpenCode CLI, pinned to `@opencode/cli@2.6.7`.
- Model provider: OpenRouter through its OpenAI-compatible Chat Completions endpoint.
- Model ID: `qwen/qwen3.5-35b-a3b`.
- OpenCode model reference: `qwen-openrouter/qwen3.5-35b-a3b`.
- Configured context ceiling: 32,000 tokens.
- Configured output ceiling: 4,096 tokens.
- OpenCode build agent step ceiling: 8.
- OpenCode model-run ceiling: 5 minutes; disposable sandbox ceiling: 10 minutes.
- Application budget target: $1.00. It is not a hard application or provider spend limit.
- Cost estimate uses conservative maximum currently listed OpenRouter route rates of $0.24/M input, $1.80/M output, $0.15/M cache read, and $0.24/M cache write. These are estimates, not provider billing records; pricing can change.

The provider credential is the existing dedicated `ED_OPEN_WEIGHT_OPENROUTER_API_KEY`; it is not the general `OPENROUTER_API_KEY`. The credential is injected by the Vercel Sandbox egress firewall transform for `openrouter.ai`. It must never enter the microVM environment, command arguments, files, OpenCode configuration, or model prompt.

## Network and isolation

1. Create one non-persistent, one-vCPU Vercel Sandbox per task.
2. During the pinned OpenCode CLI installation only, allow the package registry and the exact binary-download hosts required by the install.
3. Immediately after installation, replace bootstrap egress with a single `openrouter.ai` allow rule. The rule injects the dedicated Authorization header at the firewall.
4. Do not expose ports or an OpenCode server endpoint. Use the non-interactive `opencode run --standalone --auto --format json` CLI so each serverless task owns its private OpenCode process.
5. Stage only registered UTF-8 workspace files from the caller's selected repository. Reject sensitive paths, generated dependencies, and credential-like content.
6. Initialize a local baseline commit with no remote. OpenCode may edit the task workspace but must not commit, push, change remotes, alter Git configuration, read or edit environment files, use external directories, or use web tools.
7. Collect a bounded diff against the staged baseline. Engineering Director remains responsible for provenance validation and any subsequent workspace write.
8. Stop the non-persistent microVM after success, failure, timeout, or cancellation; its filesystem is discarded on stop.

The bootstrap allowlist is removed before the model can receive workspace content. No general Internet egress is available during the coding task. No GitHub, application, database, OAuth, Vercel, Render, or tenant credentials enter the VM.

## Explicit gates

Execution requires all of the following server-side settings:

- `ED_OPENCODE_QWEN_ENABLED=true`
- `ED_OPEN_WEIGHT_MODEL_ENABLED=true`
- A dedicated `ED_OPEN_WEIGHT_OPENROUTER_API_KEY`
- `ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED=true`, set only after an operator verifies a hard spend limit in the provider account.
- The Vercel hosted runtime with Sandbox access.

Every user task must also pass Engineering Director's authenticated workspace authorization and explicit task approval. The tool fails closed if any gate is absent. No fallback model/provider is selected.

The $1.00 application budget target is informational, not an enforced spend ceiling. Token usage is reported and cost is estimated using the conservative rates above. Model context/output limits, step limit, and timeout bound the task but do not establish a hard cost limit. They do not replace the required provider-side hard spend cap. No live sandbox or inference request is authorized by this ADR.

## Implementation status

The non-billable runtime foundation is in `src/sandbox/opencode-qwen-runtime.ts` with deterministic tests in `src/sandbox/opencode-qwen-runtime.test.ts`. A CI smoke test installs the pinned OpenCode CLI and runs it in standalone mode against a local mock OpenAI-compatible endpoint without sending model traffic or incurring inference charges. The approval-gated Eve tool is in `agent/tools/run_opencode_qwen_task.ts`.

The foundation currently:
- Builds the pinned OpenCode provider/model configuration and denies every provider except the configured Qwen route.
- Creates a non-persistent one-vCPU sandbox behind explicit feature and spend-cap gates.
- Installs the pinned OpenCode CLI using a temporary bootstrap egress allowlist.
- Restricts runtime egress to OpenRouter and injects the dedicated credential at the firewall.
- Stages the registered repository files under a repository-specific root, initializes a local baseline, runs OpenCode, and collects a bounded diff.
- Rejects secret-bearing paths and oversized prompts/output/diffs.
- Stops and deletes the sandbox in a `finally` path.

The first authenticated Eve tool integration now binds the runtime to the selected tenant workspace, checks registered-file provenance and secret paths, renews the durable workspace operation lease during execution, requests explicit task approval, and returns a bounded diff with parsed token usage and a conservative cost estimate without applying it. Remaining integration work must stream progress and apply only validated results back to the session workspace. It must not be declared ready until a real Preview task is completed after the provider-side cap and dedicated key are explicitly configured and approved.

## Acceptance criteria

- OpenCode CLI version and Qwen model ID are pinned and recorded per task.
- The model request reaches only OpenRouter after bootstrap.
- The provider credential is absent from the sandbox environment, filesystem, command arguments, and returned output.
- The sandbox cannot reach any other network host during inference.
- The task cannot read another tenant's workspace or any application secrets.
- Push, commit, remote changes, environment-file access, web tools, and external-directory access are hard-denied.
- Cancellation, timeout, and every failure path stop the microVM and discard its filesystem.
- Returned diffs are bounded and tied to the original immutable source commit and workspace revision.
- Provider usage and spend are captured; the provider-side hard cap is active.
- No GitHub write, merge, deployment, migration, or production mutation occurs without existing explicit approval.

## References

- OpenCode CLI and automation: https://opencode.ai/docs/cli/commands/
- OpenCode custom OpenAI-compatible providers and model configuration: https://opencode.ai/docs/providers/
- OpenCode permissions and hard-deny policies: https://opencode.ai/docs/permissions/ and https://opencode.ai/docs/policies/
- OpenCode CLI package, pinned MIT release: https://www.npmjs.com/package/@opencode/cli
- Vercel Sandbox microVM, network policy, credential brokering, and lifecycle: https://vercel.com/docs/sandbox
