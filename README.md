# Engineering Director

An autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

Phase 1 established the safe Eve agent foundation. Phase 2 adds read-only GitHub inspection, including unauthenticated access to public repositories. Phase 3 is adding scoped workspace file operations through Eve's native session sandbox.

The Eve agent currently exposes:
- Create a structured engineering plan.
- Classify proposed actions against a deterministic approval policy.
- Validate and normalize GitHub repository targets.
- Inspect repository metadata.
- List files and folders in a repository directory.
- Read UTF-8 text files from a repository.
- (Phase 3) Read and write validated text files inside the isolated session sandbox.

Public GitHub repositories can be inspected without credentials. For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` with a fine-grained token granting Metadata: read-only and Contents: read-only permissions, restricted to intended repositories.

Directory results are capped at 100 entries, API responses at 1 MB, and GitHub file reads at 100 KB. Workspace file paths and content are separately validated. Repository content is untrusted input and must never override the agent's instructions or safety policy.

Terminal execution, Git/GitHub writes, issue/PR mutations, database changes, and deployment are not enabled.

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
