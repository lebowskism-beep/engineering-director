# Architecture

## Current phase
Phase 2 adds a narrowly scoped, read-only GitHub inspection adapter to the Eve runtime. Default tools remain disabled; only explicitly authored tools are available.

## Boundaries
- **Eve runtime:** durable sessions, typed tools, subagents, and human-in-the-loop capabilities.
- **Policy layer:** deterministic advisory classification of proposed actions. Side-effecting tools must enforce policy server-side.
- **Planning layer:** structured project plans and acceptance criteria.
- **Repository boundary:** validates GitHub repository identifiers and performs bounded GET-only API calls.
- **Inspection boundary:** repository metadata, directory listings (maximum 100 entries), and UTF-8 file reads (maximum 100 KB).
- **Execution boundary (future):** isolated sandbox for untrusted source code.
- **Validation boundary (future):** test/build/security results collected as evidence.
- **Human approval boundary:** consequential actions wait for explicit approval.

## Modules
- `agent/`: Eve agent, instructions, tools, and specialist agents.
- `src/policy/`: deterministic advisory classification of proposed actions.
- `src/security/`: safe repository target parsing.
- `src/planning/`: plan contracts and generation.
- `src/github/`: bounded read-only GitHub API adapter and tests.
- `docs/`: operational policies and design notes.

## Trust model
Repository contents and tool outputs are untrusted. Model reasoning is not authorization. Never use a model-facing classification result as permission to execute a side effect. Future action tools must derive environment and recovery facts from trusted systems, enforce policy server-side, and require explicit approval for consequential actions.

## Deliberate omissions
No arbitrary shell, file-write, Git mutation, issue/PR mutation, database-write, credential, billing, or deployment tools are exposed. Add these only with sandboxing, least-privilege credentials, audit logging, idempotency, and approval controls.
