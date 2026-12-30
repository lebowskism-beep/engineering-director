# Provider pool research and implementation ledger

Updated: 2026-12-25
Branch: `feat/preview-tenant-db-boundary`
Scope: single-owner internal Preview only; $0 only. No merge or Production deployment.

## Admission policy

A model is admitted only when its exact provider model ID, first-party endpoint, function/tool capability, no-cost access path, and terms are checked. Quota figures described as *self-caps* are not provider guarantees. A route is not considered live merely because code exists: CI, Preview deployment, secret provisioning, authenticated streaming, tool execution, and external read-back are separate acceptance gates.

## Active first-party $0 routes

| Model | Exact model ID | Endpoint | Provider evidence | Local quota policy | Implementation status |
|---|---|---|---|---|---|
| Kimi K3.1 Pro | `moonshotai/kimi-k3.1-pro` | NVIDIA NIM `https://integrate.api.nvidia.com/v1` | NVIDIA page says free endpoint available, function calling supported, 1M context, agentic coding. | Shared NVIDIA account self-cap: 40 RPM / 400 calls per rolling 24h across all NIM models. Not a published NVIDIA quota. | Adapter, provider-wide ledger policy, Architect preference and tests added. CI/Preview/live tool call unverified. |
| GLM-5.3-Flash | `z-ai/glm-5.3-flash` | NVIDIA NIM `https://integrate.api.nvidia.com/v1` | NVIDIA NIM page says free endpoint available, function calling and reasoning supported. | Same shared NVIDIA self-cap. | Adapter, workhorse routing and tests added. CI/Preview/live tool call unverified. |
| Nemotron 3 Ultra | `nvidia/nemotron-3-ultra-550b-a55b` | NVIDIA NIM `https://integrate.api.nvidia.com/v1` | NVIDIA page says free endpoint available, function calling supported, 1M context, agentic reasoning/coding/tool calling. | Same shared NVIDIA self-cap. | Adapter, QA Reviewer preference and tests added. CI/Preview/live tool call unverified. |
| Qwen 3.8 27B (Groq) | `qwen/qwen3.8-27b` | Groq `https://api.groq.com/openai/v1` | Groq free-plan table: 10 RPM, 100 RPD, 8K TPM, 200K TPD. Org-level limits; cached tokens excluded. | Per-model 10 RPM / 100 RPD / 8K TPM / 200K TPD. Local estimator conservatively counts cached tokens. | Primary selectable Groq model, durable pre-call reservation and response-header reconciliation implemented. |
| Qwen 3.8 27B (Cloudflare) | `@cf/qwen/qwen3.8-27b` | Cloudflare account endpoint `https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1` | Cloudflare lists function calling, 262,144 context and zero data retention. Not listed among models requiring paid billing method. | Shared Workers Free allocation: 10,000 Neurons/day, reset 00:00 UTC; hard stop, no paid overage. Cost basis 40,909 input and 290,909 output Neurons per million tokens; implementation reserves 45,000/300,000. | Adapter and account-wide ledger reservation implemented. CI/Preview/live tool call unverified. |

### NVIDIA terms and limits

NVIDIA API Catalog trial terms permit internal testing/evaluation only, not production use without a subscription. This is why NIM is explicitly single-owner, internal-evaluation-only, non-Production, and swappable. NVIDIA does not publish a dependable per-model free RPM/RPD ceiling on the cited model pages; 40 RPM / 400 calls per rolling 24 hours are conservative operator self-caps, shared account-wide across Kimi, GLM-5.3-Flash, and Nemotron 3 Ultra. They must not be described as NVIDIA-guaranteed quotas.

## Deliberately not activated

| Model | Reason |
|---|---|
| GLM-5.3 | The $0 path identified in research is OpenRouter `:free`, which Andrew rejected as the primary route. Cloudflare lists `@cf/zai-org/glm-5.3` as requiring paid billing. NVIDIA's standard GLM-5.3 free NIM endpoint is deprecated. |
| DeepSeek V4.1 Flash | Cloudflare lists both `@cf/deepseek-ai/deepseek-v4.1-flash-1017` and `...-1214` as requiring paid billing or AI Gateway credits. No stable, terms-clean first-party $0 API route was established. |
| Gemini 3.8 Flash | Exact ID: `gemini-3.8-flash`. Google requires thought signatures to be preserved exactly across stateless multi-turn function calls. The current OpenAI-compatible adapter cannot prove preservation of signatures and parallel tool-call indexing. |
| Gemini 3.5 Flash-Lite | Exact ID: `gemini-3.5-flash-lite`. Same signature-preservation issue. |
| GPT-OSS 120B | Groq free endpoint and quota verified. Kept as a separate fallback-only model definition, not a selectable primary. Automatic transparent fallback is not yet implemented; on quota exhaustion the safe behavior remains controlled stop with work preserved. |
| GLM-5.3 via OpenRouter | Not implemented; OpenRouter is out of the critical path and is not a silent fallback. |
| GPT-OSS 20B, Safeguard, Llama, Nemotron Nano/Lightning, MiniMax Flash | Removed from the AutoDev selectable model set under the proven-coder admission rule. |

Gemini's documented free-tier limits are project/model-specific and can change; Google directs operators to the AI Studio rate-limit dashboard and states that displayed limits are not guaranteed. The previous research figures (500 RPD Flash-Lite and 20 RPD Flash) are not treated as universally guaranteed. Gemini remains disabled until a native signature-preserving adapter is implemented and Andrew verifies the exact project caps in AI Studio. The native Interactions API stateful mode is the documented path that automatically manages thought signatures; integrating it with Eve's streaming/tool contract remains outstanding.

## Operator setup required

Andrew must create/configure these accounts and secrets. Never send keys in chat or commit them to the repository.

1. **NVIDIA**
   - Create/sign in to NVIDIA API Catalog.
   - Generate an API key for the three model IDs above.
   - Add Preview-only `NVIDIA_API_KEY`.
   - Confirm the endpoint is still free and trial terms still permit Andrew's internal evaluation use.
   - Set Preview `NVIDIA_FREE_TRIAL_CONFIRMED=true` and `NVIDIA_INTERNAL_EVALUATION_ENABLED=true`.
   - Keep the shared self-caps at `NVIDIA_NIM_REQUESTS_PER_MINUTE_CAP=40` and `NVIDIA_NIM_REQUESTS_PER_DAY_CAP=400` unless Andrew deliberately lowers them. Do not raise above these caps without a fresh review.

2. **Google AI Studio** (not active yet)
   - Create a no-billing Free-tier project and API key.
   - Add Preview-only `GEMINI_API_KEY`.
   - Read exact model-specific RPM/RPD/TPM in AI Studio and set all six `GEMINI_*_CAP` variables.
   - Do not enable Gemini routing until native thought-signature and parallel function-call handling passes tests.

3. **Cloudflare**
   - Confirm the account is on Workers Free, not Workers Paid.
   - Create a Workers AI token and copy the account ID.
   - Add Preview-only `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, and `CLOUDFLARE_FREE_PLAN_CONFIRMED=true`.
   - The app's durable 10,000-Neuron account-wide cap remains in force regardless of the provider's own behavior.

4. **Groq**
   - Confirm the organization is on Groq Free.
   - Add/retain Preview-only `GROQ_API_KEY` and set `GROQ_FREE_PLAN_CONFIRMED=true`.

5. **Single-owner Preview**
   - Set `ENGINEERING_SINGLE_OWNER_INTERNAL_DEPLOYMENT=true`.
   - Set `ENGINEERING_INTERNAL_OWNER_PRINCIPAL_ID` to the authenticated owner's Eve `auth.current.principalId`.
   - Keep `ENGINEERING_PROVIDER_DATA_CLASSIFICATION=sensitive` unless the current task context is deliberately reviewed and classified non-sensitive. Gemini/NVIDIA are blocked for sensitive inputs.

## Security and correctness constraints

- Every hosted call requires a durable task-step ID and a SHA-256 idempotency key over task step, provider, model, and normalized request body.
- Reserve quota before network I/O. Mark submission before calling the provider. On ambiguous timeout/stream interruption, preserve the charge and do not blindly retry.
- Quota ledger is provider/model or provider-account scoped as appropriate, serialized in PostgreSQL, forced-RLS, and accessible to runtime only through narrow security-definer functions.
- Groq quota responses update remaining/reset snapshots. Cloudflare and NVIDIA use conservative local account caps.
- Gemini and NVIDIA are blocked for sensitive inputs; NVIDIA is additionally restricted to the authenticated single owner and internal trial evaluation.
- No paid fallback, multi-account/key rotation, or silent provider substitution.
- Exhaustion may stop the task with its checkpoint preserved. Automatic cross-provider fallback is not claimed as implemented until the actual provider change can be surfaced in the task event/UI before the next call.

## Evidence ledger at this commit

- Provider endpoint IDs and model capabilities: verified against official provider pages linked below.
- Groq Free model quotas and organization scope: verified against official Groq rate-limit documentation.
- Cloudflare free allocation, daily reset, model Neuron pricing and paid-billing exclusions: verified against official Cloudflare documentation.
- NVIDIA trial-only terms: verified against NVIDIA API Trial Terms.
- Unit tests: added/updated, not yet observed green at the current exact head.
- Exact-head CI: pending/unverified.
- Preview deployment SHA: not verified for this latest head.
- Preview database migration 0015: not applied; requires the dedicated migration-only login.
- Authenticated streamed response + tool call + external read-back: unverified.
- No merge, Production deployment, paid inference, or spend.

## Official sources

- NVIDIA Kimi K3.1 Pro NIM: https://build.nvidia.com/moonshotai/kimi-k3_1-pro
- NVIDIA GLM-5.3-Flash NIM: https://build.nvidia.com/z-ai/glm-5_3-flash
- NVIDIA Nemotron 3 Ultra NIM: https://build.nvidia.com/nvidia/nemotron-3-ultra-550b-a55b
- NVIDIA API Trial Terms: https://assets.ngc.nvidia.com/products/api-catalog/legal/NVIDIA%20API%20Trial%20Terms%20of%20Service.pdf
- Groq supported models: https://console.groq.com/docs/models
- Groq rate limits and headers: https://console.groq.com/docs/rate-limits
- Cloudflare Qwen 3.8 27B: https://developers.cloudflare.com/workers-ai/models/qwen3.8-27b/
- Cloudflare Workers AI pricing and free allocation: https://developers.cloudflare.com/workers-ai/platform/pricing/
- Google Gemini models: https://ai.google.dev/gemini-api/docs/models
- Google Gemini rate limits: https://ai.google.dev/gemini-api/docs/rate-limits
- Google Gemini thought signatures: https://ai.google.dev/gemini-api/docs/thought-signatures


## Evidence-gated task routing framework

- Every task step is classified before provider selection as one of plan/architect, implement, debug, adversarial review, test-write, summarize/compact, or classify/route. Difficulty, blast radius, data class, tool/structured-output/context/streaming requirements, checkpoint ID, and a stable step idempotency key are recorded.
- Hard eligibility precedes scoring: free-plan attestation and credentials, data-use permission, tool/structured-output/streaming capability, context fit, task-specific coding benchmark, quota forecast, cooldown, failure rate, and safety-specialist exclusion.
- Coding benchmark admission bar is **80/100 for the requested task type**, plus planted-defect, tool-call, and structured-output checks as required. Golden synthetic fixture definitions exist for all seven task types. Fixture definitions and unit tests are not model benchmark results.
- The verified benchmark registry is intentionally empty. No real provider/model run evidence has been recorded in Engineering Director yet, so **current proven-coder pool membership is empty**. Existing “proven” descriptions were changed to candidate status.
- Scoring records quality, quota headroom, context fit, latency, reviewer-family diversity, and stickiness with task-specific weights. Sorting is deterministic by score, provider, then model ID. A decision log includes score breakdown and exclusions.
- Quota selection requires a current ledger forecast covering per-minute and per-day budgets and the entire task. The runtime currently has no forecast reader wired into this policy, so candidates fail closed with `quota-forecast-unavailable`; the existing durable pre-call reservation remains the final hard guard.
- A checkpoint-safe rate-limit fallback planner applies cooldown, enforces a fallback cap, and carries completed step/effect keys forward while replaying only the next uncompleted step. The planner is unit-tested. The Eve execution loop does not yet consume this plan to perform an automatic provider switch; automatic fallback is therefore **not live-enabled or claimed**.
- No provider defaults. No provider was added. Nemotron is eligible only after real benchmark evidence and all per-step hard gates pass.


### Task-type score weights

| Task type | Quality | Quota | Context | Latency | Reviewer diversity | Stickiness |
|---|---:|---:|---:|---:|---:|---:|
| Plan/architect | 55 | 15 | 15 | 3 | 0 | 12 |
| Implement | 45 | 25 | 12 | 8 | 0 | 10 |
| Debug | 55 | 15 | 15 | 3 | 0 | 12 |
| Adversarial review | 50 | 15 | 12 | 3 | 15 | 5 |
| Test-write | 45 | 25 | 12 | 8 | 0 | 10 |
| Summarize/compact | 45 | 30 | 10 | 10 | 0 | 5 |
| Classify/route | 45 | 30 | 10 | 10 | 0 | 5 |

Data classification remains sensitive by default. A global environment variable or prompt wording cannot downgrade a real task. Only a trusted per-step classification path may mark synthetic/public or private-code input.
