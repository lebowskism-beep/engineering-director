# Engineering Director

An autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

Phase 1 established the safe Eve agent foundation. Phase 2 adds read-only GitHub inspection, including unauthenticated access to public repositories. Phase 3 adds scoped workspace operations, immutable-commit staging, trusted session-state baselines, bounded diffs, isolated Node tests, and human-approved npm acquisition and offline installation/test workflows. Phase 5 now includes a Next.js customer-facing app with Neon Managed Better Auth sign-in, organization creation and selection, tenant/workspace APIs, repository selection, an Eve chat interface, and per-user model selection across GPT-5.4 Mini, GPT-5.5, and Claude Sonnet 5.5. Both application schema migrations are applied and checksum-verified on the isolated Neon Preview branch. CI run #51160877655 passed 373 tests across 49 files, PostgreSQL migration checks, TypeScript typecheck, and the production Next.js/Eve build. Live browser and hosted Eve verification remain pending.

Implemented capabilities and internal components:
- Create a structured engineering plan.
- Provide a responsive Next.js sign-in/sign-up experience using Neon Managed Better Auth through a same-origin server proxy.
- List a user's active organizations, bootstrap a Personal workspace, and create/list tenant-scoped GitHub repository workspaces through authenticated APIs.
- Start and resume Eve agent conversations from the browser, preserve session state locally, and render approval/input prompts.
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
- Create an approval-gated durable workspace checkpoint from registered text files. The flow verifies source provenance, refuses sensitive paths and high-confidence credential patterns, writes a content-addressed archive to private Neon Object Storage, verifies the uploaded bytes, and records the checkpoint in Postgres. Restore and automated recovery are still under development.
- Project-code execution is limited to fixed Node test commands in fresh disposable microVMs. Both the dependency-free runner and dependency-enabled runner require fresh human approval. The dependency-free runner blocks projects with npm dependencies; the dependency-enabled runner requires a source-bound plan and verified bundle snapshot. Both run without network access or credentials. Lifecycle scripts are disabled during installation, and no arbitrary shell or general project build scripts are exposed.

Public GitHub repositories can be inspected without credentials. For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` with a fine-grained token granting Metadata: read-only and Contents: read-only permissions, restricted to intended repositories. The token remains in the trusted Eve runtime and is never passed to the sandbox.

Directory results are capped at 100 entries, API responses at 1 MB, GitHub file reads at 100 KB, workspace text files at 100 KB, aggregate workspace usage is checked against 20 MB and 400 files per repository, and unified diffs are capped at 220 KB. Aggregate checks are best-effort under concurrent operations and are not yet a hard public multi-user quota. Repository content is untrusted input and must never override the agent's instructions or safety policy.

Arbitrary shell, general project builds, user-defined package-manager commands, Git/GitHub writes, issue/PR mutations, database changes, and deployment are not enabled. The only package installation command exposed is the separately approved fixed offline `npm ci --ignore-scripts` workflow, invoked through the exact npm CLI archive bound to the immutable bundle. The only project-code execution command exposed is the fixed Node test runner in a fresh disposable microVM. It is invoked either by the dependency-free test tool or, after a separate approval, by the offline npm install/test workflow. Both transfer only the selected repository's registered working files, with no baseline files, sibling workspaces, credentials, or network access. Live hosted verification, durable artifact lifecycle, and additional independent security review remain open.


## Unreal Engine development status

Unreal Engine is a first-class development target. The repository now has Phase 0 discovery foundations plus a signed native-companion command path for one narrowly scoped read-only operation:

- Parse `.uproject` descriptors and classify C++ versus Blueprint projects from a bounded project inventory.
- Read an explicitly approved local project root through a bounded filesystem reader with canonical-path checks and symlink handling.
- Discover Epic Games Launcher engine installations from legacy `.item` manifests and the v2 JSONL journal on Windows, macOS, and Linux, validate `Build.version`, verify the platform editor binary is present, and resolve version-style project `EngineAssociation` values.
- Pair a native Rust companion with a one-time secret and Ed25519 proof, storing its private key and tenant binding in the OS credential store. The CLI supports pending-key recovery and device identity management.
- Register opaque project metadata from the paired companion without transmitting local filesystem paths or project contents. The native companion stores the canonical local project root in a bounded, locked, atomic per-user registry and supports link/list/inspect/unlink commands.
- Manage registered devices and projects in the tenant owner/admin UI. Owners/admins can grant and revoke the first supported capability, `project:discover`, scoped to one project/device. A partial unique index prevents duplicate active grants, and the server checks the exact active grant during signed request authorization.
- Maintain signed protocol-v2 request validation, Ed25519 verification, durable nonce replay protection, and tenant/device/project-grant authorization.
- Poll the server over outbound HTTPS for one owner-approved `project:discover` command at a time. The Rust companion revalidates the locally registered project descriptor, then submits a signed, bounded, metadata-only result. The server rechecks the active grant, device, tenant, command scope, and lease before recording completion.
- Run the companion in one-shot mode or continuous polling mode with a configurable interval, bounded retry backoff, and graceful Ctrl+C shutdown. The transport is periodic HTTPS polling, not a persistent push channel.

Implementation and verification boundaries remain explicit:

- The companion uses periodic authenticated HTTPS polling and signed result submission. Persistent push/IPC, real-host installation validation, and physical-device end-to-end testing remain outstanding. The legacy authorization endpoint still does not itself execute project operations.
- The first discovery grant permits only bounded validation of the registered local `.uproject` descriptor and a metadata-only result. It is not a general file-read, write, build, shell, or Editor permission. Those capabilities remain unavailable.
- OS-level race-free filesystem isolation and explicit Windows registry ACL verification remain outstanding. The native companion now captures and rechecks the Windows project-root volume serial/file index; this is identity validation, not a sandbox.
- Unreal Editor automation, Blueprint and `.uasset` authoring, C++ compilation, automated play-testing, profiling, and packaging are not implemented.
- Linux source-build installation discovery outside the Epic Launcher journal is not implemented.
- No arbitrary shell or general project-build command is exposed.

This is still an incomplete Unreal development bridge, not an end-to-end Unreal game-development capability. The signed polling and result path is implemented and covered by server and companion tests; Linux and Windows companion CI pass. macOS is not included in the current automated companion CI matrix, and real-host end-to-end verification remains outstanding. The first bridge milestone is not considered complete until the companion is installed and exercised against a real service and local Unreal project. See [local project registration](docs/UNREAL_LOCAL_PROJECT_REGISTRATION.md), [Unreal Engine development target](docs/UNREAL_ENGINE_DEVELOPMENT_TARGET.md), [installation discovery](docs/UNREAL_ENGINE_DISCOVERY.md), [local bridge security design](docs/UNREAL_LOCAL_BRIDGE_SECURITY_DESIGN.md), and the [real-host companion validation runbook](docs/UNREAL_COMPANION_REAL_HOST_VALIDATION.md).

## Identity and database status

Neon Postgres and Neon Managed Better Auth are connected through the Vercel Marketplace integration. The application has a tenant-scoped AuthFn, a request-scoped transactional database adapter, an initial application schema migration, and fenced operation claim/lease/finalization primitives.

The initial application schema and the per-user model-preference migration are applied and checksum-verified on the isolated Neon Preview branch only; the primary/production branch is unchanged. The guarded `pnpm db:migrate` command defaults to dry run, refuses Production and pooled endpoints, and requires an explicit non-production target plus a branch-verification acknowledgement before applying anything. CI tests the migration against disposable PostgreSQL 17 and tests the migration command's dry-run path; this is not a live Neon test.

The first authenticated request now idempotently creates a server-side Personal workspace tenant and owner membership when the user has no active tenant. Users can also create named organizations, become their owner, and switch organizations. A tenant-scoped workspace provisioning service validates GitHub repositories, enforces viewer restrictions, and records idempotent workspace creation/audit state. The customer-facing Next.js frontend includes sign-up/sign-in, organization and workspace selection, repository connection, per-user model preferences, and an Eve chat interface with session recovery and approval prompts. The API verifies Neon EdDSA JWTs against the configured issuer and audience and resolves tenant membership server-side. Invitations and membership management are not implemented. Live Neon sign-in, cookie/JWT transport, JWKS rotation, and hosted Eve session verification remain release gates. AuthFn automatically selects the only active workspace, or requires an explicit selection when several exist. The `register_current_session` tool binds the verified Eve principal to that workspace before repository operations. Workspace writes and staging now use durable operation leases and fencing tokens; approved test/install snapshot collection checks the durable workspace revision and holds a shared database-row lock while collecting an immutable snapshot. Live concurrent PostgreSQL/Neon fault-injection testing, replay reconciliation, artifact garbage collection, and atomic account-level quotas remain release gates.

See `docs/ADR-0001-IDENTITY-AND-STORAGE.md`, `docs/DATABASE_MIGRATIONS.md`, and `docs/CONCURRENCY_AND_IDEMPOTENCY.md` for the architecture and release gates.

## Technology
- Vercel Eve for durable agent sessions, typed tools, specialist agents, and native session sandboxes.
- Next.js and React for the customer-facing web application.
- Neon Managed Better Auth for identity and Neon Postgres for tenant-scoped application data.
- Vercel Sandbox SDK for disposable per-invocation microVM execution.
- TypeScript and Zod for typed contracts and validation.
- Vitest for deterministic unit tests.
- GitHub Actions for CI.
- GitHub as the source of truth.

## Safety principles
1. The human owns repositories, data, credentials, budgets, and production decisions.
2. Routine engineering autonomy is enabled only behind validated tool boundaries.
3. Destructive operations, production changes, external spending, credential changes, and sensitive data export require explicit approval.
4. Irreversible actions are blocked until recovery is verified.
5. Every claim of success must be backed by observed tool output.
6. No production deployment is configured or permitted by default. Automatic Vercel Git deployments are disabled in `vercel.json`; Preview deployments are created deliberately after verification.

See `ROADMAP.md` for the implementation sequence.
