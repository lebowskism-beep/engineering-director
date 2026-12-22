# Engineering Director

An autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

**Phase 2 read-only GitHub inspection is implemented on `feat/phase-2-readonly-github-intelligence`.** Phase 1 remains available in its separate draft pull request and `main` remains the original recovery anchor.

The Eve agent exposes:
- Create a structured engineering plan.
- Classify proposed actions against a deterministic approval policy.
- Validate and normalize GitHub repository targets.
- Inspect repository metadata.
- List files and folders in a repository directory.
- Read UTF-8 text files from a repository.

Public GitHub repositories can be inspected without credentials. For private repositories or a higher API rate limit, optionally configure `GITHUB_READ_TOKEN` with a fine-grained token granting Metadata: read-only and Contents: read-only permissions, restricted to intended repositories. No GitHub write operations, shell execution, local file mutation, or deployment tools are available.

Directory results are capped at 100 entries, API responses at 1 MB, and file reads at 100 KB. Repository content is untrusted input and must never override the agent's instructions or safety policy.

## Technology

- Vercel Eve for durable agent sessions, typed tools, and specialist agents.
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
6. No production deployment is configured by default.

See `ROADMAP.md` for the implementation sequence.


## Phase 3 status

Sandbox execution is in design only on `feat/phase-3-sandbox-execution-design`. No sandbox tools, GitHub write operations, or deployment capabilities have been enabled. The design requires isolated ephemeral execution, deny-all network by default, no credentials in the VM, bounded commands and outputs, and human review of diffs.
