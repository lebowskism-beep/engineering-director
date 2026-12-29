# Apprentice

A modern AI workspace and autonomous agent for thinking, building, and getting real work done, with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

Latest exact-head CI verification: [run 51747621951](https://github.com/lebowskism-beep/engineering-director/actions/runs/51747621951) completed successfully on PR #35 head `7675f9d7d0a9a3c4805073d90b7c9a0e4da65ac4` (2026-12-25). All workflow steps passed, including restricted-role migration validation, migrations 0001–0014, signed-context/forced-RLS proof, quota concurrency, migration dry-run safety, typecheck, unit tests, Ollama/OpenCode checks, Eve/Nitro and Next.js builds, portable container build, OAuth page verification, self-hosted smoke tests, durable Postgres workflow evaluation, and process-restart recovery. This supersedes earlier statements in this section that described the current exact-head run as pending; historical run records below remain historical evidence for their respective SHAs.

Latest verified application-code head for PR #35: `ab4639c1e6274fa752c058f9c7c7f9cd4d2bf773` (2026-12-25). Platform CI [run 51741655199](https://github.com/lebowskism-beep/engineering-director/actions/runs/51741655199) passed on that exact head, including restricted non-superuser migration validation, migrations 0001–0014, signed-context/forced-RLS integration tests, typecheck, unit tests, application builds, self-hosted smoke tests, durable Postgres workflow evaluation, and process-restart recovery. The documentation/runtime-state CI run [51744226541](https://github.com/lebowskism-beep/engineering-director/actions/runs/51744226541) completed successfully on exact head `e7df629513f6756161d8c9620df93a82e222bfc2`. It passed restricted non-superuser migration validation, migrations 0001–0014, signed-context/forced-RLS proof, quota concurrency checks, migration dry-run safety, typecheck, unit tests, local Ollama harness syntax, OpenCode mock-provider protocol, Eve/Nitro and Next.js builds, portable self-hosted container build, OAuth page verification, self-hosted Next.js/Eve smoke tests, durable Postgres workflow evaluation, and process-restart recovery. Later documentation-only commits add the canonical `docs/PROJECT-CONTEXT.md` and reconcile the README, security review, migration guide, Sprites runbook, and roadmap. Documentation CI runs [51744930514](https://github.com/lebowskism-beep/engineering-director/actions/runs/51744930514) and [51744959591](https://github.com/lebowskism-beep/engineering-director/actions/runs/51744959591) were cancelled by superseding commits. Run [51745001220](https://github.com/lebowskism-beep/engineering-director/actions/runs/51745001220) was superseded before completion. Documentation-head CI [run 51745044946](https://github.com/lebowskism-beep/engineering-director/actions/runs/51745044946) completed successfully on exact head `10326b92942e4485ce720210a14acf49fb0bf4b0`, including restricted-role migration validation, migrations 0001–0014, signed-context/forced-RLS proof, quota concurrency, migration dry-run safety, typecheck, unit tests, local Ollama/OpenCode checks, Eve/Nitro and Next.js builds, portable container build, OAuth page verification, self-hosted smoke tests, durable Postgres workflow evaluation, and process-restart recovery. This verifies that exact documentation head. The successful `51744226541` result verifies the exact `e7df629` tree, not later commits. The earlier full application-code pass remains run 51741655199 on head `ab4639c1e6274fa752c058f9c7c7f9cd4d2bf773`.

The Android CI evidence remains the previously inspected universal and arm64-only debug APKs from PR #31. They are OAuth-only debug artifacts, not release-signed or physical-device-validated builds; the API base URL was intentionally unset, so they do not verify Android tenant/workspace APIs, Eve operations, or storage. Physical-device, app-link, and end-to-end Android API validation remain open.

The core web application, Eve agent, tenant/workspace APIs, Android client, local-model routing, and safety boundaries are implemented. Automated checks cover TypeScript, unit tests, PostgreSQL-backed transaction integration, disposable-database migration checks, application builds, smoke tests, and durable workflow restart recovery. Live browser, hosted Eve, live worker execution, end-to-end Android API, storage integrity/deletion, and Preview application security-boundary verification remain open. PR #31 and PR #35 remain open, draft, and unmerged.

The authorized Neon Preview branch now has 30 application tables; migrations 0001–0014 are applied. All 30 tables have RLS enabled and FORCE RLS, with 120 policies, and are owned by `ed_table_owner`. The restricted `ed_runtime_login` is non-superuser and NOBYPASSRLS, inherits only `ed_runtime`, and has intended access across 29 application tables. The restricted `ed_worker_login` is non-superuser and NOBYPASSRLS, inherits only `ed_worker_runtime`, and can SELECT/UPDATE only `app.sprites_exec_termination_outbox`. Neither login can access signing keys or belongs to `neon_superuser`. The active 32-byte signing key is installed in the database; a valid signed context was accepted and an invalid signature denied. Five sensitive/metadata Vercel variables are configured for Preview branch `feat/preview-tenant-db-boundary`. No secret values were read back or disclosed.

The private `engineering-workspaces` object-storage bucket exists in Preview but contains zero objects. Application upload/read-back/integrity/deletion and restore tests have not been completed. The restricted database credentials and signing key have **not** yet been exercised by a deployed application: no Vercel Preview deployment was triggered, so startup, request-level authorization, worker execution, and post-deployment health checks remain unverified. Neon also retains platform-managed `cloud_admin` ADMIN OPTION memberships from `engineering_director` to the two application login roles with `SET OPTION=false`; the application logins cannot assume those roles, and this remains a platform-managed cleanup limitation. **Do not treat Preview tenant isolation as end-to-end accepted until a separately approved Preview deployment and live application tests pass.** Production remains untouched.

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
- Create an approval-gated durable workspace checkpoint from registered text files. The code path verifies source provenance, refuses sensitive paths and high-confidence credential patterns, and is designed to write a content-addressed archive to private Neon Object Storage and record it in Postgres. The private Preview bucket exists but is empty; application upload/read-back/integrity/deletion, restore, and automated recovery are not yet verified.
- Project-code execution is limited to fixed Node test commands in fresh disposable microVMs. Both the dependency-free runner and dependency-enabled runner require fresh human approval. The dependency-free runner blocks projects with npm dependencies; the dependency-enabled runner requires a source-bound plan and verified bundle snapshot. Both run without network access or credentials. Lifecycle scripts are disabled during installation, and no arbitrary shell or general project build scripts are exposed.

Public GitHub repositories can be inspected without credentials. For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` with a fine-grained token granting Metadata: read-only and Contents: read-only permissions, restricted to intended repositories. The token remains in the trusted Eve runtime and is never passed to the sandbox.

Directory results are capped at 100 entries, API responses at 1 MB, GitHub file reads at 100 KB, workspace text files at 100 KB, aggregate workspace usage is checked against 20 MB and 400 files per repository, and unified diffs are capped at 220 KB. Aggregate checks are best-effort under concurrent operations and are not yet a hard public multi-user quota. Repository content is untrusted input and must never override the agent's instructions or safety policy.

Arbitrary shell, general project builds, user-defined package-manager commands, Git/GitHub writes, issue/PR mutations, database changes, and deployment are not enabled. The only package installation command exposed is the separately approved fixed offline `npm ci --ignore-scripts` workflow, invoked through the exact npm CLI archive bound to the immutable bundle. The only project-code execution command exposed is the fixed Node test runner in a fresh disposable microVM. It is invoked either by the dependency-free test tool or, after a separate approval, by the offline npm install/test workflow. Both transfer only the selected repository's registered working files, with no baseline files, sibling workspaces, credentials, or network access. Live hosted verification, durable artifact lifecycle, and additional independent security review remain open.

## Identity and database status

Neon Postgres and Neon Managed Better Auth are connected through the Vercel Marketplace integration. The application has a tenant-scoped AuthFn, a request-scoped transactional database adapter, an initial application schema migration, and fenced operation claim/lease/finalization primitives.

The authorized Neon Preview branch has migrations 0001–0014 applied, with RLS enabled and forced on all 30 application tables. The restricted runtime and worker logins, verifier/key-owner boundary, and signing key have been provisioned and checked directly against Neon. Their credentials and keyring are configured only for Vercel Preview branch `feat/preview-tenant-db-boundary`. The guarded `pnpm db:migrate` command defaults to dry run, refuses Production and pooled endpoints, and requires an explicit non-production target plus a branch-verification acknowledgement before applying anything. CI tests migrations against disposable PostgreSQL 17; live Neon catalog and signed-context checks provide separate Preview evidence. The remaining database release gate is application-level exercise after a separately approved Preview deployment.

The first authenticated request now idempotently creates a server-side Personal workspace tenant and owner membership when the user has no active tenant. Users can also create named organizations, become their owner, and switch organizations. A tenant-scoped workspace provisioning service validates GitHub repositories, enforces viewer restrictions, and records idempotent workspace creation/audit state. The customer-facing Next.js frontend includes sign-up/sign-in, organization and workspace selection, repository connection, per-user model preferences, and an Eve chat interface with session recovery and approval prompts. The API verifies Neon EdDSA JWTs against the configured issuer and audience and resolves tenant membership server-side. Invitations and membership management are not implemented. Live Neon sign-in, cookie/JWT transport, JWKS rotation, and hosted Eve session verification remain release gates. AuthFn automatically selects the only active workspace, or requires an explicit selection when several exist. The `register_current_session` tool binds the verified Eve principal to that workspace before repository operations. Workspace writes and staging now use durable operation leases and fencing tokens; approved test/install snapshot collection checks the durable workspace revision and holds a shared database-row lock while collecting an immutable snapshot. Live concurrent PostgreSQL/Neon fault-injection testing, replay reconciliation, artifact garbage collection, and atomic account-level quotas remain release gates.

See `docs/ADR-0001-IDENTITY-AND-STORAGE.md`, `docs/DATABASE_MIGRATIONS.md`, and `docs/CONCURRENCY_AND_IDEMPOTENCY.md` for the architecture and release gates.

## Model routing and cost

Model routing is fail-closed. Set `ENGINEERING_DIRECT_MODEL_ROUTING=groq` and configure the server-side `GROQ_API_KEY` to use Groq's OpenAI-compatible API with the fixed `openai/gpt-oss-120b` model. This route is intended for Groq's free tier and remains subject to organization-level request and token limits; a provider rate-limit response is surfaced rather than routed to a paid provider. No paid fallback or automatic provider switching is enabled. Set `local` to use an operator-managed Ollama model without hosted inference charges. Set `direct` or `gateway` only to opt into their separately metered providers. If the mode is unset or invalid, agent model calls stop with a configuration error. Provider credentials remain server-only. Hosted voice is separately disabled by default.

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
6. Preview/staging deployment is gated on verified acceptance, free-tier quota headroom, and a tested rollback path. Production deployment remains gated on full release acceptance and rollback readiness. Vercel Git deployments are disabled in `vercel.json`; do not deploy automatically.

See `ROADMAP.md` for the implementation sequence.


## Procedural 3D and physics simulation

Daedala is a planned first-class specialist capability for the final Apprentice product. It will run through the paired local-worker architecture with typed, allowlisted operations and explicit project-trust checks. It is not yet an available Apprentice tool. See [the Daedala integration decision](docs/DAEDALA-INTEGRATION.md) for scope, security boundaries, runtime compatibility and acceptance criteria.
