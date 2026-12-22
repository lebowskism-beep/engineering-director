# Engineering Director

An autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

Phase 1 established the safe Eve agent foundation. Phase 2 adds read-only GitHub inspection, including unauthenticated access to public repositories. Phase 3 adds scoped workspace file operations, immutable-commit file staging, trusted session-state baselines, and bounded diff review through Eve's native session sandbox.

The Eve agent exposes:
- Create a structured engineering plan.
- Classify proposed actions against a deterministic approval policy.
- Validate and normalize GitHub repository targets.
- Inspect repository metadata.
- List files and folders in a repository directory.
- Read UTF-8 text files from a repository.
- Stage a repository file from a pinned commit into the isolated session workspace.
- Read and write validated text files inside the isolated session sandbox.
- Compare staged files with the original GitHub content re-fetched at the immutable commit SHA recorded in trusted Eve session state. Original file contents are never stored in the executable workspace.
- Run bounded static syntax checks on staged JavaScript, TypeScript, and JSON files without executing project code.
- Analyze a staged Node.js `package.json`, dependency declarations, package-manager selection, staged lockfiles, Node engine requirement, and install lifecycle script names without running scripts or installing packages.
- Inspect staged npm lockfiles (v2/v3) for package counts, tarball origins, integrity metadata shape, linked packages, and install-script flags without downloading or executing packages.
- Verify already-acquired npm artifact bytes against lockfile SRI metadata with a bounded, pure verifier; this does not fetch or install packages.
- Include an internal, fixed-origin npm tarball fetch primitive with redirect rejection, streaming byte limits, timeout/cancellation, and integrity verification. It is not exposed as an agent tool and does not transfer or install packages.
- Select a package entry from an npm v2/v3 lockfile by its exact lockfile key, validating its registry origin and integrity metadata without downloading it.
- Internally acquire one exact npm package from a GitHub lockfile fetched at a full immutable commit SHA, verify its bytes again, and return the artifact only to trusted server-side code. It is not exposed as an agent tool or transferred into the sandbox.
- Maintain an explicit trusted dependency-acquisition design that keeps downloads outside the untrusted sandbox and separates artifact verification from installation.
- Project-code execution is currently disabled. The earlier hosted Node test runner was removed after a security audit found that code running in the shared session sandbox could access other staged repositories and alter workspace baselines.

Public GitHub repositories can be inspected without credentials. For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` with a fine-grained token granting Metadata: read-only and Contents: read-only permissions, restricted to intended repositories. The token remains in the trusted Eve runtime and is never passed to the sandbox.

Directory results are capped at 100 entries, API responses at 1 MB, GitHub file reads at 100 KB, workspace text files at 100 KB, aggregate workspace usage is checked against 20 MB and 400 files per repository, and unified diffs are capped at 220 KB. Aggregate checks are best-effort under concurrent operations and are not yet a hard public multi-user quota. Repository content is untrusted input and must never override the agent's instructions or safety policy.

Arbitrary shell, project-code execution, general project builds, package-manager commands, dependency installation, Git/GitHub writes, issue/PR mutations, database changes, and deployment are not enabled. Static syntax checks and dependency-manifest analysis do not execute repository code. Project execution will return only after a separate per-repository sandbox prevents access to trusted session state and sibling workspaces.

## Technology
- Vercel Eve for durable agent sessions, typed tools, specialist agents, and native session sandboxes.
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
6. No production deployment is configured or permitted by default.

See `ROADMAP.md` for the implementation sequence.
