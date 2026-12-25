# Engineering Director

> **Project context:** [Canonical AutoDev / Engineering Director project context](docs/PROJECT-CONTEXT.md) · [FWRC acceptance gates](docs/FULLY-WORKING-RELEASE-CANDIDATE.md) · [Roadmap](ROADMAP.md)

Engineering Director is the current development identity for **AutoDev**, an autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

> **Authority note:** The detailed implementation and environment statements below are historical inventory, not a current release certification or authorization to deploy/migrate. Use [Canonical Project Context](docs/PROJECT-CONTEXT.md) for the reconstructed status and safety constraints, then verify the exact source SHA, CI, and live environment before acting.

Latest verified continuation: `feat/android-native-client-final`, application-code head `a5cf867b2ec980155b75fa17a9ac53e44230806c`, with documentation evidence updates through `ff36447b4771320c9d87eb06a5b73a0d707f815b`. Platform CI passed 672 tests across 81 files (run 51446492408); Android debug APK build and upload passed (run 51446492479). The debug APK SHA-256 is `9faaab238394ea8f5e4ff1a20df233e0e63444cb5de64c435a579ba60f109850`. This is not a signed release build or physical-device validation.

The core web application, Eve agent, tenant/workspace APIs, Android client, local-model routing, and safety boundaries are implemented. Platform CI passes 672 tests across 81 files, plus TypeScript, database checks against disposable PostgreSQL, application builds, smoke tests, and durable workflow restart recovery. Android debug APK build and artifact integrity verification passed on the current application-code head. Physical-device, live browser, live Neon application-schema, and hosted Eve verification remain open.

The application schema migrations are committed but have **not** been applied to the connected Neon Preview project. A read-only inspection on 2026-12-23 found only the provider-owned `neon_auth` schema, no `app.schema_migrations` table, and no application tables. The Preview project also has no object-storage bucket. Do not infer live Neon readiness from CI's disposable PostgreSQL tests.

Implemented capabilities and internal components:
- Create a structured engineering plan.
- Provide a responsive Next.js sign-in/sign-up experience using Neon Managed Better Auth through a same-origin server proxy.
- List a user's active organizations, bootstrap a Personal workspace, and create/list tenant-scoped GitHub repository workspaces through authenticated APIs.
- Start and resume Eve agent conversations from the browser, preserve session state locally, and render approval/input prompts.
- Use the native Expo/React Native Android client for Neon OAuth PKCE sign-in, secure token persistence, organization/workspace listing, and authenticated Eve transport.
- Select a reviewed GPT or Claude model for new sessions; the preference is stored per user and enforced by a server-side allowlist.
- Classify proposed actions against a deterministic approval policy.
- Validate and normalize GitHub repository targets.
- Inspect repository metadata.
- List files and folders in a repository directory.
- Read UTF-8 text files from a repository.
- Stage a repository file from a pinned commit into the isolated session workspace.
- Read and write validated text files inside the isolated session sandbox.
- Inspect the trusted workspace revision before requesting approval for isolated test or dependency installation; any intervening edit or staging operation invalidates that approval.
- Compare staged files with the original GitHub content re-fetched at the immutable commit SHA recorded in trusted Eve session state. Original file contents are never stored in the executable workspace.
- Run bounded static syntax checks on staged JavaScript, TypeScript, and JSON files without executing project code.
- Run dependency-free JavaScript Node tests in a fresh disposable Vercel microVM with deny-all network, no credentials, one vCPU, 2 GB memory, a 30-second command timeout, and 16 KB output caps per stream. Only tracked files from the selected repository are transferred; baseline files and sibling repositories are excluded.
- Analyze a staged Node.js `package.json`, dependency declarations, package-manager selection, staged lockfiles, Node engine requirement, and install lifecycle script names without running scripts or installing packages.
- Inspect staged npm lockfiles (v2/v3) for package counts, tarball origins, integrity metadata shape, linked packages, and install-script flags without downloading or executing packages.
- Verify already-acquired npm artifact bytes against lockfile SRI metadata with a bounded, pure verifier; this does not fetch or install packages.
- Include an internal, fixed-origin npm tarball fetch primitive with redirect rejection, streaming byte limits, timeout/cancellation, and integrity verification. It is not exposed as an agent tool and does not transfer or install packages.
- Select a package entry from an npm v2/v3 lockfile by its exact lockfile key, validating its registry origin and integrity metadata without downloading it.
- Internally acquire one exact npm package from a GitHub lockfile fetched at a full immutable commit SHA, verify its bytes again, and return the artifact only to trusted server-side code. It is not exposed as an agent tool or transferred into the sandbox.
- Create a read-only npm dependency plan from package.json and package-lock.json fetched at the same immutable commit. It requires an exact npm version pin, strong SRI metadata syntax/algorithm/length checks for every package (artifact bytes are not downloaded or verified), the default npm registry origin, no local links, and a maximum of 100 locked packages. It returns a source-bound plan ID consumed by the separate always-approval-gated acquisition tool; planning itself does not download or install anything.
- Acquire a complete immutable npm v3 dependency graph and the exact npm CLI version declared by the repository through an agent-facing tool with always-required human approval. Dependency and CLI archives are downloaded through the fixed registry broker, independently SRI-verified, preflighted in a deny-network microVM, and committed to a temporary Vercel snapshot. Live hosted microVM verification, durable artifact lifecycle, and account-level concurrency/spend controls remain open.
- Install and test from a verified dependency-bundle snapshot through a separate agent-facing tool with always-required human approval. It rechecks source provenance and every artifact SHA-256, safely extracts the separately hash-bound npm CLI archive, verifies the exact CLI version and Node engine compatibility, invokes that pinned CLI for `npm ci --offline --ignore-scripts`, and then runs only the fixed Node test command. Live hosted verification and general build commands are not yet enabled.
- Preflight verified npm tarballs without extracting them: enforce compressed/expanded size limits, entry-count and path-depth bounds, package-root paths, and reject links, special files, traversal, duplicate/case-colliding paths, and malformed archives.
- Maintain an explicit trusted dependency-acquisition design that keeps downloads outside the untrusted sandbox and separates artifact verification from installation.
- Create an approval-gated durable workspace checkpoint from registered text files. The code path verifies source provenance, refuses sensitive paths and high-confidence credential patterns, and is designed to write a content-addressed archive to private Neon Object Storage and record it in Postgres. The connected Preview project currently has no storage bucket or application schema, so live checkpoint persistence is not available or verified. Restore and automated recovery are still under development.
- Project-code execution is limited to fixed Node test commands in fresh disposable microVMs. Both the dependency-free runner and dependency-enabled runner require fresh human approval. The dependency-free runner blocks projects with npm dependencies; the dependency-enabled runner requires a source-bound plan and verified bundle snapshot. Both run without network access or credentials. Lifecycle scripts are disabled during installation, and no arbitrary shell or general project build scripts are exposed.

Public GitHub repositories can be inspected without credentials. For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` with a fine-grained token granting Metadata: read-only and Contents: read-only permissions, restricted to intended repositories. The token remains in the trusted Eve runtime and is never passed to the sandbox.

Directory results are capped at 100 entries, API responses at 1 MB, GitHub file reads at 100 KB, workspace text files at 100 KB, aggregate workspace usage is checked against 20 MB and 400 files per repository, and unified diffs are capped at 220 KB. Aggregate checks are best-effort under concurrent operations and are not yet a hard public multi-user quota. Repository content is untrusted input and must never override the agent's instructions or safety policy.

Arbitrary shell, general project builds, user-defined package-manager commands, Git/GitHub writes, issue/PR mutations, database changes, and deployment are not enabled. The only package installation command exposed is the separately approved fixed offline `npm ci --ignore-scripts` workflow, invoked through the exact npm CLI archive bound to the immutable bundle. The only project-code execution command exposed is the fixed Node test runner in a fresh disposable microVM. It is invoked either by the dependency-free test tool or, after a separate approval, by the offline npm install/test workflow. Both transfer only the selected repository's registered working files, with no baseline files, sibling workspaces, credentials, or network access. Live hosted verification, durable artifact lifecycle, and additional independent security review remain open.

## Identity and database status

Neon Postgres and Neon Managed Better Auth are connected through the Vercel Marketplace integration. The application has a tenant-scoped AuthFn, a request-scoped transactional database adapter, an initial application schema migration, and fenced operation claim/lease/finalization primitives.

The initial application schema and per-user model-preference migration are committed but not applied to Neon. A read-only check of the connected `engineering-director-preview` project found no `app` schema or migration ledger. The guarded `pnpm db:migrate` command defaults to dry run, refuses Production and pooled endpoints, and requires an explicit non-production target plus a branch-verification acknowledgement before applying anything. CI tests migrations against disposable PostgreSQL 17 and tests the dry-run path; this is not a live Neon test.

The first authenticated request now idempotently creates a server-side Personal workspace tenant and owner membership when the user has no active tenant. Users can also create named organizations, become their owner, and switch organizations. A tenant-scoped workspace provisioning service validates GitHub repositories, enforces viewer restrictions, and records idempotent workspace creation/audit state. The customer-facing Next.js frontend includes sign-up/sign-in, organization and workspace selection, repository connection, per-user model preferences, and an Eve chat interface with session recovery and approval prompts. The API verifies Neon EdDSA JWTs against the configured issuer and audience and resolves tenant membership server-side. Invitations and membership management are not implemented. Live Neon sign-in, cookie/JWT transport, JWKS rotation, and hosted Eve session verification remain release gates. AuthFn automatically selects the only active workspace, or requires an explicit selection when several exist. The `register_current_session` tool binds the verified Eve principal to that workspace before repository operations. Workspace writes and staging now use durable operation leases and fencing tokens; approved test/install snapshot collection checks the durable workspace revision and holds a shared database-row lock while collecting an immutable snapshot. Live concurrent PostgreSQL/Neon fault-injection testing, replay reconciliation, artifact garbage collection, and atomic account-level quotas remain release gates.

See `docs/ADR-0001-IDENTITY-AND-STORAGE.md`, `docs/DATABASE_MIGRATIONS.md`, and `docs/CONCURRENCY_AND_IDEMPOTENCY.md` for the architecture and release gates.

## Model routing and cost

Model routing is fail-closed. Set `ENGINEERING_DIRECT_MODEL_ROUTING=local` to use an operator-managed Ollama model without hosted inference charges. Set `direct` only to opt into metered OpenAI/Anthropic provider SDK calls, or `gateway` only to opt into the metered Vercel AI Gateway. If the mode is unset or invalid, agent model calls stop with a configuration error instead of silently sending prompts to a hosted provider. Provider credentials remain server-only. Hosted voice is separately disabled by default.

## Execution and sandbox cost

The session sandbox defaults to the local JustBash adapter in local/self-hosted runtimes. A Vercel runtime fails closed unless the operator explicitly selects a hosted provider through `ENGINEERING_DIRECTOR_SANDBOX_PROVIDER`. Disposable microVM execution for untrusted project tests and npm workflows is disabled unless the operator explicitly sets `ENGINEERING_DIRECTOR_EXECUTION_PROVIDER=vercel` in the hosted Vercel runtime. Vercel Sandbox and Sprites may incur usage charges; they are optional upgrades, not the default operating path. With no provider selected, execution tools fail closed rather than silently provisioning hosted resources.

## Technology
- Vercel Eve for durable agent sessions, typed tools, specialist agents, and native session sandboxes.
- Next.js and React for the customer-facing web application.
- Neon Managed Better Auth for identity and Neon Postgres for tenant-scoped application data.
- Optional, explicitly enabled Vercel Sandbox adapter for disposable per-invocation microVM execution.
- TypeScript and Zod for typed contracts and validation.
- Vitest for deterministic unit tests.
- GitHub Actions for CI.
- GitHub as the source of truth.

## Portability and dependency policy

Engineering Director prefers open-source, self-hostable, standards-based components when they preserve or improve security, reliability, and product capability. A public SDK does not make its hosted service self-hostable. See `docs/ADR-0006-OPEN-SOURCE-DEPENDENCY-POLICY.md` for the dependency inventory and replacement order.

The main application now has a generic Node.js 24 container build path: see `Dockerfile` and `docs/SELF-HOSTING.md`. CI builds the container without publishing it. This does not yet replace Neon Managed Auth, the hosted execution provider, or the separate OAuth pages service.

CI also generates a dependency license inventory from the frozen pnpm lockfile and publishes it as an artifact. Unknown license declarations are flagged for manual review; the inventory is not a legal opinion or a complete transitive SBOM.

The repository's pnpm 10 pin is updated to 10.34.10 rather than remaining on the initial 10.0.0 release. This is a maintenance/security patch update, not a package-manager migration. The lockfile format remains unchanged.

## Safety principles
1. The human owns repositories, data, credentials, budgets, and production decisions.
2. Routine engineering autonomy is enabled only behind validated tool boundaries.
3. Destructive operations, production changes, external spending, credential changes, and sensitive data export require explicit approval.
4. Irreversible actions are blocked until recovery is verified.
5. Every claim of success must be backed by observed tool output.
6. Staging and production deployments are prohibited by the current project authorization. Vercel Git deployments are disabled in `vercel.json`, and the Render OAuth blueprint has `autoDeploy: false`.

See `ROADMAP.md` for the implementation sequence.
