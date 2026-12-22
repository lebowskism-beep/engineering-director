# Technical Debt Register

This register reflects the implementation on feat/product-app as of 2026-12-22. CI coverage is not a substitute for live hosted verification.

| ID | Item | Risk | Planned resolution |
|---|---|---|---|
| TD-001 | Dependency lockfile maintenance | The lockfile can become stale as dependencies change | Keep pnpm-lock.yaml committed and CI on frozen-lockfile installs; update it only with reviewed dependency changes |
| TD-002 | No durable project/task store | Work history and project-level plans are not persisted as a durable customer-facing task ledger | Design a tenant-scoped task/project store after the core workflow contracts stabilize |
| TD-003 | GitHub inspection has not been exercised in a live Eve session | Tool discovery, permissions, rate limits, or API runtime behavior may differ from unit tests | Run public-repository inspection in a real Eve session; separately test private access with an optional fine-grained read-only token |
| TD-004 | General project builds and arbitrary commands remain disabled | The agent can run only fixed dependency-free Node tests and an approval-gated offline npm install/test workflow; it cannot run arbitrary project build commands or user-defined scripts | Design narrowly scoped build profiles with explicit approvals, deny-network isolation, resource limits, provenance, output bounds, and execution evidence |
| TD-005 | Directory listings are capped at 100 entries | Large folders are incomplete | Add explicit bounded pagination with clear continuation metadata |
| TD-006 | Hosted Vercel Sandbox and Eve workflows have not been exercised end-to-end | CI proves compilation and mocked contracts, not real hosted sandbox behavior | Run a narrowly scoped approval-gated sandbox smoke test and record actual runtime evidence after the current Preview head is deployed |
| TD-007 | No independent security review has been completed | Sandbox, tenant isolation, approval, and workspace boundaries have not received a separate reviewer pass | Complete a dedicated threat-model and implementation review before enabling general project builds, GitHub writes, or customer release |
| TD-008 | Durable operation recovery and complete side-effect coverage remain incomplete | Workspace writes, GitHub staging, checkpoint creation, and restore use durable fenced operation claims, but dependency bundle acquisition/installation/execution still need complete durable intent, result, and artifact-reference coverage | Extend the operation ledger to every external side effect; add idempotent intent reservation, interruption reconciliation, provider-enforced quota reservation, and live concurrency/fault-injection tests |
| TD-009 | Identity and tenant administration are not live-verified or complete | Real sign-in/JWKS behavior, tenant switching/revocation, invitations, membership administration, and role-aware resource permissions remain unproven or incomplete | Verify Neon Managed Better Auth tokens and JWKS rotation in a browser; implement invitations, revocation, role-aware authorization, and account settings |
| TD-010 | Dependency bundle snapshots can be orphaned by workflow replay | A snapshot can commit before its reference is durably stored; retries may leave orphaned snapshots or repeat external work | Persist an idempotent acquisition intent before snapshot creation and reconcile or clean up ambiguous commits |
| TD-013 | Durable workspace restore recovery is incomplete | The implemented restore only targets an empty session workspace. A failure after the first write can leave partial files and an unresolved operation until lease expiry/quarantine | Add a verified pre-restore safety checkpoint, bounded replacement/rollback, interrupted-operation reconciliation, guarded unquarantine, and reference-aware garbage collection |
| TD-014 | Live Neon Object Storage verification is pending | The SigV4 canonical-request defect is fixed and covered by a deterministic regression vector, but the corrected code has not been deployed against the private bucket | Deploy the exact current feature-branch head to protected Preview after the Vercel quota permits; verify real PUT/GET/read-back/integrity/delete and checkpoint creation |
| TD-015 | Workspace and account quotas are not provider-enforced | Current aggregate workspace checks are bounded safeguards, not atomic tenant/account budgets; per-user concurrency, storage, package-download, sandbox-runtime, and spend reservations are not fully enforced before billable work | Add transactional reservations and provider-enforced hard limits before public multi-user release |


| TD-016 | Android client and mobile auth are not implemented | No Android project or APK workflow exists. A reusable Eve transport adapter now exists, but Neon Managed Better Auth token retrieval, cookie persistence, refresh, and deep-link compatibility have not been proven on Android. | Pass CI for the Eve transport adapter, then run the Expo auth/session compatibility spike on a real Android runtime before implementing login and the rest of the native UI. |
| TD-017 | Vercel-independent hosting and execution are not implemented | CI verifies the self-hosted Next.js/Eve process and health route. Durable Workflow storage is still local by default; `src/sandbox/execution-provider.ts` imports `@vercel/sandbox`; `agent/sandbox.ts` selects VercelSandbox on Vercel; and `agent/channels/eve.ts` enables `vercelOidc()` for trusted service callers. | Configure and test `@workflow/world-postgres` across restart/recovery, replace both sandbox paths with a conformance-tested provider, and replace or remove Vercel OIDC after caller inventory. Obtain explicit approval before creating external resources. See ADR-0003. |
| TD-018 | Vercel AI Gateway remains a model-routing dependency | The current model catalog routes OpenAI and Anthropic model IDs through Vercel AI Gateway. A server-host migration alone would leave a Vercel service dependency. | Evaluate direct OpenAI/Anthropic SDK providers or an independent gateway. Preserve model allowlists, per-user preferences, server-only credentials, usage attribution, and budget enforcement. Obtain approval before enabling paid provider usage. See ADR-0003. |


## Resolved implementation gaps

| ID | Resolution | Evidence |
|---|---|---|
| TD-011 | Application schema migrations 0001, 0002, and 0003 are applied and checksum-verified on the isolated Neon Preview branch. Production remains unchanged. | Neon branch migration and catalog verification recorded in ARCHITECTURE.md and CHANGELOG.md |
| TD-012 | The customer-facing Next.js application shell, Neon Managed Better Auth client/proxy, tenant/workspace APIs, repository picker, model preferences, and Eve chat/session UI are implemented. | Current feature-branch source and CI run #1941; live authenticated browser flow remains a release gate |

## Operational boundaries

- GitHub is the source of truth. The current implementation remains on the feat/product-app branch in draft PR #26.
- Automatic Git-triggered Vercel deployments are disabled. Deploy only deliberate, verified milestones to conserve the Hobby deployment quota.
- The current Vercel Preview is older than the current branch head. Do not describe it as verification of the SigV4 fix or latest UI.
- No production deployment, production database migration, PR merge, paid plan change, or paid resource provisioning is authorized by this register.
