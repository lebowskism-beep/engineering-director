# Architecture

## Current phase
Phase 2 provides bounded, read-only GitHub repository inspection. Public repositories can be inspected without credentials; an optional fine-grained token supports private repositories. Default Eve tools remain disabled, and only explicitly authored tools are exposed.

Phase 3 adds scoped workspace file operations, immutable-commit GitHub file staging, trusted session-state baseline metadata, bounded diff review, isolated Node test execution, immutable npm dependency planning, offline lockfile preparation, bounded archive preflight, and transactional graph acquisition. Verified artifacts are stored in a deny-network Vercel Sandbox snapshot. An internal installer can restore that snapshot, revalidate the source-bound plan and artifact hashes, check exact Node/npm versions, run `npm ci --offline --ignore-scripts`, and execute the fixed Node test command in a fresh deny-network microVM. The acquisition and installation workflows are exposed as separate agent tools, each with an always-required human approval prompt. Live hosted verification, durable artifact lifecycle, approval-flow verification, and account-level quotas remain outstanding. The exact npm CLI archive is acquired from validated registry metadata, SRI-verified, stored as a separate toolchain record in the immutable bundle manifest, preflighted in a deny-network microVM, safely extracted into a dedicated runtime directory, hash-checked, and invoked by the offline installer. Arbitrary shell, general project build commands, Git writes, GitHub writes, merge, and deployment remain out of scope.

## Vercel project and deployment boundary
The repository is linked to the `engineering-director` project in the `KungFuDrew` Vercel team. The Git integration uses `main` as the production branch. Project creation unexpectedly triggered a production-target deployment of the existing `main` baseline; that deployment is READY. This does not authorize future production releases. Feature work remains on the draft pull request branch and must be reviewed and verified before any merge or production promotion. GitHub remains the source of truth. Do not use Vercel snapshots as the only recovery path.

## Boundaries
- **Eve runtime:** durable sessions, typed tools, subagents, and human-in-the-loop capabilities.
- **Policy layer:** deterministic advisory classification of proposed actions. Side-effecting tools must enforce policy server-side.
- **Planning layer:** structured project plans and acceptance criteria.
- **Repository boundary:** validates GitHub repository identifiers and performs bounded GET-only API calls.
- **Inspection boundary:** repository metadata, directory listings (maximum 100 entries), and UTF-8 file reads (maximum 100 KB).
- **Sandbox boundary:** Eve-owned per-session workspace accessed by authored tools through `ctx.getSandbox()`; the Vercel provider uses deny-all network policy.
- **Workspace boundary:** fixed repository-scoped paths, bounded text reads/writes, and traversal rejection. Trusted per-repository revision state marks mutations in progress and invalidates prior approvals; test runners recheck after collecting the in-memory snapshot. Eve `defineState.update()` is a read/replace operation, not a documented atomic compare-and-set or mutex, so these revisions are a stale-approval guard, not a concurrency lock.
- **Staging boundary:** trusted runtime fetches regular UTF-8 text from GitHub at a validated immutable commit SHA, writes only the working copy into the sandbox, and stores baseline digest/commit metadata in Eve's trusted session state.
- **Diff boundary:** trusted runtime re-fetches the original file at the stored immutable commit, verifies its digest, then passes the original content to a fixed `diff -u` command without writing a baseline file into the workspace; new files are compared against an empty baseline and output is capped at 220 KB.
- **Execution boundary:** a fresh `@vercel/sandbox` microVM receives only registered working files for one selected repository. It has deny-all network, no credentials, 1 vCPU/2 GB memory, a 30-second Node test command timeout, bounded output, and is deleted after the run.
- **Dependency-plan boundary:** `plan_npm_dependencies` reads only root `package.json` and `package-lock.json` from one immutable commit, requires a pinned npm patch version, verifies package graph metadata against the lockfile, and rejects external origins, local links, and weak/missing SRI. It returns a deterministic approval-bound plan ID; it never downloads or installs packages, and SRI metadata is not artifact-byte verification. It cannot access the Eve session workspace, trusted baselines, or sibling repositories.
- **Validation boundary:** static syntax validation runs in the trusted application. The dependency-free runner executes only the fixed Node built-in test command; the approval-gated dependency-enabled runner performs only fixed offline `npm ci --ignore-scripts` followed by the same Node test command. General build commands and user-defined package scripts are not enabled.
- **Change review boundary:** bounded diff returned for human review; no automatic push or merge.
- **Human approval boundary:** consequential actions wait for explicit approval.

## Modules
- `agent/`: Eve agent, instructions, tools, sandbox configuration, and specialist agents.
- `src/policy/`: deterministic advisory classification of proposed actions.
- `src/security/`: safe repository target parsing.
- `src/planning/`: plan contracts and generation.
- `src/github/`: bounded read-only GitHub API adapter and tests.
- `src/sandbox/`: scoped workspace paths, content validation, immutable staging, trusted baseline diffs, workspace file tracking, and isolated Node test orchestration.
- `docs/`: operational policies and design notes.

## Authentication and session ownership

`agent/channels/eve.ts` now authenticates Neon Managed Better Auth bearer tokens with the configured JWKS, requires `sub` and `exp`, checks active membership in the application schema, and maps each user+tenant pair to a tenant-scoped Eve principal. Verified Vercel OIDC service callers and local development remain supported; `placeholderAuth()` is the final fail-closed fallback. Eve's built-in session-member guard remains in place. The Next.js customer frontend implements Neon Managed Better Auth sign-up/sign-in, same-origin auth proxy, JWT retrieval, tenant/workspace APIs, repository selection, and Eve chat/session recovery. Live Neon sign-in, cookie/JWT transport, and hosted Eve verification remain open. Individual tools and custom routes must also recheck tenant membership inside their protected database transaction. Eve custom-channel paths are authored app URLs outside the reserved `/eve/v1/*` protocol namespace, and Vercel requires explicit service routing for custom channel endpoints. Neon Postgres and Neon Managed Better Auth are connected through the Vercel Marketplace integration. Database and auth URL/JWKS variables are present in Vercel Preview and Production environments. The `feat/product-app` Preview environment overrides them with branch-specific Neon URLs and a dedicated cookie-signing secret; secret values were not read. The initial application SQL migration at `db/migrations/0001_application_foundation.sql` is applied and verified on the isolated Neon `engineering-director-preview` branch only. The primary `main`/production branch remains unchanged. The Preview Vercel environment is branch-scoped to `feat/product-app`, with matching Neon branch connection and Auth URLs. `src/db/transaction.ts` provides a request-scoped Neon Pool transaction boundary; `src/db/tenant-memberships.ts` performs the active membership lookup; `src/db/operations.ts` provides transactional operation claim, lease renewal, and completion primitives with fencing tokens and audit events; `src/auth/neon-managed-auth.ts` verifies Neon Managed Better Auth JWTs and maps memberships to tenant-scoped Eve principals; and `src/auth/tenant-caller.ts` validates the session context used by tools. Live Neon token/browser verification and per-tool transactional ownership checks remain open. The initial application schema is applied and verified on the isolated Preview branch only; the primary/production branch was not modified. See docs/ADR-0001-IDENTITY-AND-STORAGE.md.

## Trust model

Repository contents and tool outputs are untrusted. Model reasoning is not authorization. Never use a model-facing classification result as permission to execute a side effect. Trusted runtime tools validate all arguments before using the sandbox. Credentials stay in the Eve app runtime and are never copied into the sandbox. The sandbox does not receive host filesystem access.

## Sandbox lifecycle

Eve owns one session sandbox for file staging/editing and manages it across turns. Authored tools call `ctx.getSandbox()` only during managed tool execution. Do not stop that sandbox after an individual tool call. On Vercel, the native Vercel Sandbox provider is used with deny-all egress; local development explicitly uses Eve's constrained just-bash provider.

Project tests do not run in the session sandbox. Each permitted test invocation creates a separate disposable Vercel microVM with `persistent: false`, deny-all egress, no credentials, and only the selected repository's tracked working files. The VM is deleted after the fixed Node test command finishes.

## Deliberate omissions

No arbitrary shell, general build command, Git mutation, issue/PR mutation, database-write, credential, billing, or deployment tools are exposed. The dependency-enabled tool wrapper invokes the internal runner only after a fresh human approval. The runner installs only from a verified local bundle with network disabled and lifecycle scripts suppressed, then runs only the fixed Node test command. The core runner is not itself an authorization mechanism. The bundle and install adapters have passed CI typecheck, unit tests, and Eve build, but neither has been exercised against a live hosted microVM. The exact npm version declared by the project is acquired and extracted into a dedicated runtime path inside the isolated microVM; its archive hash and reported version are checked before use. No general build or user-defined npm script is executed. See `docs/EXECUTION_DESIGN.md`.
