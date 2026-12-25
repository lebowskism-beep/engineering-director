# Architecture

## Current phase

Engineering Director is a customer-facing Next.js application and an Eve-based agent orchestrator. Eve provides durable sessions, typed tools, subagents, and workflow execution; the application coordinates model providers and guarded engineering tools. The product goal is a multi-user development environment for both experienced engineers and people who do not already know how to code.

The implementation includes bounded read-only GitHub inspection, repository-scoped Eve workspaces, trusted file staging and diff review, immutable source provenance, approval-gated npm dependency acquisition, offline installation, and isolated Node test execution. Dependency archives and the exact npm CLI are resolved through fixed trusted registry paths, integrity-verified, preflighted, and executed only inside disposable deny-network microVMs. The only enabled test command is Node's built-in test runner; arbitrary shell, general project builds, and user-defined package scripts remain disabled.

## Vercel project and deployment boundary

The repository is linked to the `engineering-director` Vercel project. The project runtime is pinned to Node 24.x. GitHub is the source of truth. Automatic Git-triggered deployments are disabled in `vercel.json` so ordinary branch updates do not consume Vercel deployment quota. Preview deployments are created deliberately after verification. A fresh protected Preview deployment was successfully created from exact branch head `8eda1f59419c61ed64ad5b8d9d2d0f09d979ed6a` after the previous deployment quota issue. The Next.js app and Eve/Nitro server both built successfully. Unauthenticated smoke checks returned the app homepage and auth session endpoint successfully while tenant, workspace, and model-preference APIs correctly returned 401. Browser sign-up/sign-in and an authenticated Eve session remain unverified. No feature-code production release has occurred.

The initial project-creation action produced a production-target deployment from the empty `main` baseline. That artifact is not the application and does not authorize future production releases. No merge or production promotion is permitted without explicit approval. Do not use Vercel snapshots as the only recovery path; Git remains the source of truth.

## Boundaries

- **Eve runtime:** durable sessions, typed tools, subagents, and human-in-the-loop capabilities.
- **Policy layer:** deterministic advisory classification. Every side-effecting tool independently validates its inputs and authorization server-side.
- **Planning layer:** structured project plans and acceptance criteria.
- **Repository boundary:** validates GitHub repository identifiers and performs bounded GET-only API calls. No GitHub push, commit, PR creation, or merge capability is exposed.
- **Inspection boundary:** repository metadata, directory listings (maximum 100 entries), and UTF-8 file reads (maximum 100 KB).
- **Sandbox boundary:** Eve-owned per-session workspace accessed through authored tools using `ctx.getSandbox()`; the Vercel provider uses deny-all network policy.
- **Durable file-storage boundary:** Neon Object Storage is enabled on the isolated Preview branch and the private `engineering-workspaces` bucket exists. The latest read-only inspection found it empty. The current Vercel Preview environment has no configured variables, so the branch-scoped storage credential is not wired into the application runtime. The server-only adapter validates endpoint branch/region, canonical tenant/workspace keys, archive size, cancellation, and SHA-256 integrity. Its SigV4 canonical-header block includes the required terminating newline and a regression test pins the correction, but the corrected adapter has not been exercised against live S3. The `checkpoint_workspace` flow and restore implementation exist in code; neither has passed live Preview upload/read-back/integrity/cleanup acceptance. Application migrations are also absent from the Preview database, so these flows are not live-ready. Non-empty restore, durable rollback, and automated reconciliation remain unimplemented. See `docs/WORKSPACE_RESTORE_DESIGN.md` for the proposed expanded restore/recovery design. Postgres remains the intended ownership/metadata source of truth.
- **Workspace boundary:** fixed repository-scoped paths, bounded text reads/writes, traversal rejection, a 20 MB / 400-file aggregate limit, and trusted baseline metadata. Workspace writes and staging use durable database operation claims, actor-bound idempotency, leases, and fencing tokens.
- **Snapshot boundary:** approved test/install tools verify the durable workspace revision and hold a shared workspace-row lock while collecting a complete immutable in-memory snapshot. The separate `checkpoint_workspace` tool uses an exclusive fenced workspace operation, checks registered-file provenance and secret patterns, and commits a durable object-storage checkpoint only after remote byte verification. The session-local `defineState` revision is only a supplemental stale-state detector, not a distributed lock.
- **Staging boundary:** trusted runtime fetches regular UTF-8 text from GitHub at a validated immutable commit SHA, writes only the working copy into the sandbox, and stores baseline digest/commit metadata in trusted Eve session state.
- **Diff boundary:** trusted runtime re-fetches the original file at the stored immutable commit, verifies its digest, then passes the original content to a fixed diff command without writing a baseline file into the workspace. Output is bounded.
- **Execution-provider boundary:** agent tools depend on the provider-neutral `ExecutionProvider` contract in `src/sandbox/execution-provider.ts`, not directly on the Vercel SDK. The initial `vercel-sandbox` adapter is the only enabled provider and is selected explicitly through `ENGINEERING_DIRECTOR_EXECUTION_PROVIDER`; unknown providers fail closed. The contract covers disposable sandbox creation, snapshot-backed creation, bounded commands, file transfer, cancellation, snapshot commit, and cleanup. A second provider is not enabled until it passes the same isolation and contract tests.
- **Execution boundary:** each permitted test/install invocation creates a fresh disposable microVM through the selected execution provider. It receives only the selected repository's registered working files or approved immutable snapshot, uses deny-all network, receives no credentials, runs with 1 vCPU / 2 GB memory, bounded command time and output, and is deleted after execution. The VM has 64 GB ephemeral disk; a smaller disk quota is not currently enforced.
- **Dependency-plan boundary:** `plan_npm_dependencies` reads only root `package.json` and `package-lock.json` from one immutable commit, requires a pinned npm patch version, verifies package graph metadata against the lockfile, and rejects external origins, local links, and weak/missing SRI. It never downloads or installs packages.
- **Validation boundary:** static syntax validation runs in the trusted application. The dependency-free runner executes only fixed `node --test --test-reporter=dot`; the approval-gated dependency-enabled runner performs fixed offline `npm ci --offline --ignore-scripts` followed by the same Node test command. General build commands and user-defined package scripts are disabled.
- **Human approval boundary:** npm artifact acquisition, dependency installation, and test execution require fresh human approval. Approval does not replace durable idempotency or replay reconciliation.
- **Deployment boundary:** no automatic Git deployments, no deployment tool exposed to the agent, no merge, and no production release without explicit human approval.

## Modules

- `agent/`: Eve agent, instructions, tools, sandbox configuration, and specialist agents.
- `app/`: Next.js customer UI and authenticated application APIs.
- `lib/auth/`: Neon Managed Better Auth browser/server clients and proxy.
- `src/ai/`: reviewed model catalog and user preference contracts.
- `src/auth/`: Neon JWT verification and trusted tenant/workspace caller extraction.
- `src/db/`: transactional tenant, workspace, session, model-preference, operation, audit, and migration repositories.
- `src/github/`: bounded read-only GitHub API adapter.
- `src/sandbox/`: workspace paths, content validation, immutable staging, provenance, dependency acquisition, offline installation, and isolated test execution.
- `src/policy/`: deterministic advisory classification.
- `src/planning/`: plan contracts and generation.
- `docs/`: architecture decisions, security model, approval policy, execution design, migration and concurrency notes.

## Authentication and tenant ownership

Neon Managed Better Auth owns the `neon_auth` schema. Application tenant/workspace data lives in the `app` schema. The browser uses the Neon auth SDK and same-origin auth proxy. The application verifies Neon Managed Better Auth EdDSA JWTs against the configured JWKS, exact issuer and audience, and required subject/expiry claims. Active tenant membership is resolved server-side; Eve principal identity is derived as `tenantId:userSubject`. Client-supplied tenant/workspace headers select an existing resource only after membership checks and do not grant access.

The Next.js customer frontend implements sign-up/sign-in, organization and workspace selection, repository connection, per-user model selection, and Eve chat/session recovery with approval prompts. The authenticated tenant API supports first-personal-tenant bootstrap and idempotent named organization creation with owner membership. Invitations and membership administration are not implemented. The model catalog uses a server-side allowlist for GPT-5.4 Mini, GPT-5.5, and Claude Sonnet 5.5. Live browser authentication, cookie/JWT transport, JWKS rotation, live Neon transaction use, hosted Eve session behavior, and live model generation remain unverified.

The application migrations are **not applied** to the current isolated `engineering-director-preview` Neon branch. The latest live read-only inspection on 2026-12-23 found the provider-owned `neon_auth` schema but no `app` schema, `app.schema_migrations` ledger, or application tables. Do not infer live schema readiness from migration tests against disposable PostgreSQL or from historical changelog entries. The primary/production branch remains unchanged. The request-scoped database adapter uses bounded serializable transactions, statement/lock timeouts, rollback, and deterministic cleanup. See `docs/ADR-0001-IDENTITY-AND-STORAGE.md` and `docs/NEON_MANAGED_AUTH.md`.

## Durable workspace coordination

`src/db/operations.ts` implements transactional operation claim, lease renewal, and completion with workspace row locking, idempotency-key/payload binding, actor binding, monotonic fencing tokens, lease expiry, quarantine, quota finalization hooks, and audit events. `agent/lib/workspace-operation.ts` wires these controls into `write_workspace_file` and `stage_repository_file`. Both require a registered user-owned Eve session and persist successful results for safe replay.

Approved test/install snapshot collection reads the approved durable workspace revision and holds a shared workspace-row lock during file collection. The immutable snapshot is passed to the isolated runner after the lock is released. This protects the workspace mutation/snapshot boundary. It does not yet provide complete durable replay handling for npm bundle acquisition, dependency installation, execution, or artifact reference persistence. Live concurrent PostgreSQL/Neon fault-injection tests, atomic account-level quota reservation, artifact reconciliation/garbage collection, and a smaller VM disk quota remain release gates. See `docs/CONCURRENCY_AND_IDEMPOTENCY.md` and proposed `docs/ADR-0002-EXECUTION-PROVIDER-PORTABILITY.md`.

## Trust model

Repository contents and tool outputs are untrusted. Model reasoning is not authorization. Never use a model-facing classification result as permission to execute a side effect. Trusted runtime tools validate arguments and derive identity from verified session context. Credentials stay in the application runtime and are never copied into the sandbox. The sandbox does not receive host filesystem access.

## Sandbox lifecycle

Eve owns one session sandbox for file staging/editing and manages it across turns. Authored tools call `ctx.getSandbox()` only during managed tool execution. Do not stop that sandbox after an individual tool call. On Vercel, the native Vercel Sandbox provider uses deny-all egress; local development explicitly uses Eve's constrained just-bash provider.

Project tests do not run in the session sandbox. Each permitted invocation creates a separate disposable microVM through the execution-provider adapter with `persistent: false`, deny-all egress, no credentials, and only the selected repository's approved files or immutable snapshot. The VM is deleted after the fixed Node test command finishes.

## Deliberate omissions

The agent does not expose arbitrary shell, general project build commands, user-defined npm scripts, lifecycle scripts, direct SQL, credential editing, billing changes, GitHub push/PR/merge, or deployment tools. Trusted application APIs do perform bounded tenant/workspace provisioning and durable operation/audit writes; the model cannot issue arbitrary database mutations. Dependency acquisition, installation, and test runners require fresh human approval and use isolated deny-network microVMs. The real registry archive, approval prompts, and hosted microVM flow still require live verification.

## Model-provider routing

The root agent retains its current Vercel AI Gateway model-ID path by default. A separately gated direct-provider path is implemented behind `ENGINEERING_DIRECT_MODEL_ROUTING=direct`. It maps only the application allowlist to Eve 1.24.0's direct OpenAI/Anthropic model helpers and supplies explicit provider-verified context-window sizes. Direct routing requires server-only `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY`; a Vercel Gateway key is not interchangeable. Do not enable the flag until Preview credentials are explicitly configured and live provider/tool/streaming/compaction tests pass. The Gateway remains in use by any unaudited decision-model or delegated-agent path.
