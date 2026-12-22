# Architecture

## Current phase
Phase 1 establishes the policy and planning foundation. The runtime is Vercel eve. Default tools are disabled; the agent cannot yet edit arbitrary repositories or run shell commands.

## Boundaries
- **Eve runtime:** durable sessions, typed tools, subagents, and human-in-the-loop capabilities.
- **Policy layer:** deterministic classification of proposed actions before execution.
- **Planning layer:** structured project plans and acceptance criteria.
- **Repository boundary:** validates repository identifiers before future GitHub integrations.
- **Execution boundary (future):** isolated sandbox for untrusted source code.
- **Validation boundary (future):** test/build/security results collected as evidence.
- **Human approval boundary:** consequential actions wait for explicit approval.

## Modules
- `agent/`: eve agent, instructions, tools, and specialist agents.
- `src/policy/`: deterministic action policy.
- `src/security/`: safe repository target parsing.
- `src/planning/`: plan contracts and generation.
- `docs/`: operational policies and design notes.

## Trust model
Repository contents and tool outputs are untrusted. Model reasoning is not authorization. Sensitive operations will be separate tools with explicit approval. The model must not receive unrestricted credentials or direct production access.

## Deliberate Phase 1 omissions
No arbitrary shell, file-write, database-write, credential, billing, or deployment tools are exposed. Add these only with sandboxing, least-privilege credentials, audit logging, idempotency, and approval controls.
