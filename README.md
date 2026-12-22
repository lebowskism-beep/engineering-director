# Engineering Director

An autonomous full-stack software engineering agent with explicit safety boundaries, durable execution, auditable project context, and evidence-based validation.

## Project status

**Phase 0: repository baseline established.** The repository was confirmed empty before initialization. This first commit is the recovery anchor for subsequent work.

## Product principles

1. The human owns repositories, data, credentials, budgets, and production decisions.
2. The agent may autonomously inspect, plan, edit, test, and commit within an approved working branch.
3. Destructive operations, production changes, external spending, and sensitive access require explicit approval.
4. Every claim of success must be backed by observed tool output.
5. Existing project architecture and behavior must be preserved unless a change is explicitly planned.

## Planned foundation

- Vercel eve for durable agent sessions, typed tools, approvals, and specialist subagents.
- GitHub as the source of truth.
- Isolated execution for untrusted project code.
- A policy layer that classifies actions before tools execute.
- A project-inspection and planning workflow before implementation.
- Automated tests, independent review, and release gates.

## Development

The framework scaffold and runtime implementation will be added in the next development increment after validating the current eve CLI and package documentation. See `ROADMAP.md` once Phase 1 is committed.

## Safety

No production deployment is configured by default. No production credentials are required for local development. Never put secrets in source control, logs, agent memory, or model-visible tool output.
