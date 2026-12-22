# Engineering Director

An autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Current status

**Phase 1 foundation committed on `feat/phase-1-agent-foundation`.** The private repository began empty. The first commit is preserved on `main` as the recovery anchor; all implementation work is isolated on the feature branch.

The initial eve agent exposes three non-destructive tools:
- Create a structured engineering plan.
- Classify proposed actions against a deterministic approval policy.
- Validate and normalize GitHub repository targets.

Two specialist agent definitions are included: Architecture Reviewer and Independent QA Reviewer.

**This is not yet a full coding agent.** GitHub repository access, sandboxed execution, controlled file editing, durable task storage, and actual human approval workflows remain future phases. Default eve tools are disabled to prevent premature shell or filesystem access.

## Technology

- Vercel eve for durable agent sessions, typed tools, and specialist agents.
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
