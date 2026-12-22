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


## Phase 3 execution design (not yet implemented)

The proposed execution boundary is an isolated, ephemeral Vercel Sandbox Firecracker microVM for untrusted source code. Default to `networkPolicy: "deny-all"`, `persistent: false`, one vCPU, a short timeout, and explicit cleanup. The trusted Eve runtime owns GitHub/Vercel credentials and sandbox lifecycle; the VM receives only task-scoped source files and no credentials.

The first increment is limited to public repositories pinned to validated immutable commit SHAs. If staging source requires weakening deny-all network isolation, stop and redesign. Private repository execution is deferred until credential brokering keeps secrets outside the VM.

Commands must be server-side allow-listed, argument-validated, time-bounded, and output-capped. A command succeeds only when its observed exit code is zero. Return bounded evidence and a reviewable diff; do not push, merge, or deploy. No sandbox execution tools are enabled yet.
