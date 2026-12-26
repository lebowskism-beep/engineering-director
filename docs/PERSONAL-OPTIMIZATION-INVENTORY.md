# Personal single-owner optimization inventory

Updated: 2026-12-25
Target: single-owner internal engineering tool. This document is an evidence-backed removal plan; it does not authorize deleting the safety spine or skipping acceptance.

## Preserve without weakening

| Capability | Evidence / location | Decision |
|---|---|---|
| Verified owner authentication | `src/auth/neon-managed-auth.ts`, `agent/channels/eve.ts`, `agent/lib/dynamic-model-selection.ts` | Keep. All hosted free routes require the authenticated Eve principal to match the server-configured owner ID; Production and public multi-user use are blocked. |
| Approval policy and enforcement | `docs/APPROVAL_POLICY.md`, approval-gated workspace and dependency tools under `agent/tools/` | Keep. Do not replace explicit approvals with agent instructions or auto-approval. |
| Evidence, provenance, immutable revisions and checkpoints | `src/sandbox/workspace-provenance.ts`, `src/sandbox/workspace-revisions.ts`, `src/sandbox/workspace-snapshot-archive.ts`, `agent/tools/checkpoint_workspace.ts`, `agent/tools/restore_workspace_checkpoint.ts` | Keep. These are the recoverability/evidence spine. |
| Quota checkpointing and idempotency | `src/ai/provider-quota-ledger.ts`, `src/ai/provider-quota-fetch.ts`, `db/migrations/0015_provider_quota_ledger.sql` | Keep. Provider reservations must remain durable and fail closed. |
| Workspace isolation and safe execution | `src/sandbox/*`, `src/sandbox/execution-provider.ts`, `agent/providers/sprites-sandbox.ts` | Keep. Do not replace isolated execution with arbitrary host shell access. |
| Minimal specialists | `agent/subagents/architect/agent.ts`, `agent/subagents/qa-reviewer/agent.ts` | Keep these two direct-delegation roles. Their preferred models are policy-controlled. Add no auction or agent market. |

## Removal candidates

| Area | Evidence | Proposed action | Safety / dependency condition |
|---|---|---|---|
| Paid model billing and entitlement | `src/ai/paid-model-entitlement.ts` always returns false; `agent/lib/dynamic-model-selection.ts` rejects paid routes; `agent/lib/direct-models.ts` maps paid OpenAI/Anthropic models; paid model IDs in `src/ai/model-catalog.ts` | Remove paid catalog entries, direct/gateway routes, entitlement stub and dead tests. Keep only `local`, `groq`, and `pool` routing. | Must retain fail-closed behavior for unknown routes and no-paid-fallback tests. |
| Auction / agent market | `src/orchestration/agent-market.ts` contains bidding, scoring and auction selection; matching test and ADR-0011 describe agent market. | Remove auction implementation and tests. Mark ADR as superseded by fixed minimal specialists and direct delegation. | Preserve durable task graph, leases, activity events, approvals and result provenance. Confirm no runtime imports before deletion. |
| Multi-tenant memberships and role machinery | `src/db/tenant-memberships.ts`, `src/db/tenant-provisioning.ts`, `src/db/tenant-transaction.ts`, `src/web/tenant-context.ts`, `src/auth/tenant-caller.ts`, `app/api/tenants/route.ts`, tenant selection in web/native UI | Replace multi-organization membership, role and selection flows with one owner identity and one personal workspace. Remove tenant creation/selection UI and multi-member roles. | Do not drop tables or disable RLS until all protected tables, policies, storage objects, APIs and workflow jobs are mapped. Replace tenant predicates with owner predicates and prove cross-owner isolation before deleting legacy schema. |
| Tenant-oriented migrations and RLS | `db/migrations/0001_application_foundation.sql`, `0014_signed_tenant_rls_boundary.sql`, tenant isolation proof and migration tests | Consolidate toward a minimal single-owner database identity boundary. | Keep database-enforced owner isolation. Do not simply remove RLS or run destructive migrations. Preview-only migration chain; no Production changes. |
| Dead UI and API surface | `app/api/tenants/*`, workspace organization selector and tenant-role UI in `app/ui/engineering-director-app.tsx` and `apps/android/AgentWorkspace.tsx` | Replace with a simple personal workspace entry point; remove organization switcher and member/role controls. | Preserve sign-in, session restoration, workspace access, approvals, quota/provider disclosure, checkpoint status and evidence. |
| Legacy OpenRouter configuration | Preview has a legacy `OPENROUTER_API_KEY` environment variable; active source has no OpenRouter route. | Remove the stale Preview variable after confirming no deployment dependency; keep it out of code and examples. | No key rotation or paid provider activation. |
| Local Ollama | `src/ai/local-model-provider.ts`, `src/ai/local-model-runtime.ts`, local model status API | Keep as a later optional provider; not enabled until Andrew provides hardware and an authenticated tunnel/gateway. | Never expose a raw local Ollama port publicly. |
| Gemini | `src/ai/free-provider-models.ts` contains a direct adapter but `src/ai/provider-pool-runtime.ts` deliberately marks it unavailable. | Keep dormant until native thought-signature and parallel-tool-call handling is proven; then activate with verified AI Studio caps. | No OpenAI-compatible shortcut for Gemini 3 tool use. |

## Execution order

1. Stabilize the current provider pool and obtain exact-head CI evidence.
2. Remove paid model catalog/routes/entitlement scaffolding and auction code; validate exact head.
3. Map every tenant/RLS dependency and storage/query boundary. Build a single-owner identity design with database-level owner isolation.
4. Convert web and Android to a personal workspace UX, remove org/member UI and endpoints, preserve sign-in and acceptance.
5. Migrate only the isolated Preview database after verifying the target and rollback path. Never run a destructive migration against Production.
6. Re-run the nine-criterion authenticated acceptance harness, planted-defect exercise, interruption/resume proof, and external read-back.

## Current status

- This is an inventory and proposed sequence, not a claim that the removals are complete.
- No tenant/RLS tables have been dropped.
- No approval, evidence, checkpoint, provenance, or workspace isolation controls have been removed.
- No merge, Production deployment, paid inference, or spend.
