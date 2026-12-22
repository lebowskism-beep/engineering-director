# Architecture

## Current phase

Phase 2 provides bounded, read-only GitHub repository inspection. Public repositories can be inspected without credentials; an optional fine-grained token supports private repositories. Default Eve tools remain disabled, and only explicitly authored tools are exposed.

Phase 3 adds scoped workspace file operations through Eve's native session sandbox. Terminal execution, Git writes, GitHub writes, merge, and deployment remain out of scope.

## Boundaries
- **Eve runtime:** durable sessions, typed tools, subagents, and human-in-the-loop capabilities.
- **Policy layer:** deterministic advisory classification of proposed actions. Side-effecting tools must enforce policy server-side.
- **Planning layer:** structured project plans and acceptance criteria.
- **Repository boundary:** validates GitHub repository identifiers and performs bounded GET-only API calls.
- **Inspection boundary:** repository metadata, directory listings (maximum 100 entries), and UTF-8 file reads (maximum 100 KB).
- **Sandbox boundary:** Eve-owned per-session workspace accessed by authored tools through `ctx.getSandbox()`; Vercel and Docker providers use deny-all network policy.
- **Workspace boundary:** fixed repository-scoped paths, regular UTF-8 text files only, bounded reads/writes, and traversal rejection.
- **Validation boundary (future):** fixed allow-listed commands with captured exit codes and bounded output.
- **Change review boundary (future):** bounded diff returned for human review; no automatic push or merge.
- **Human approval boundary:** consequential actions wait for explicit approval.

## Modules
- `agent/`: Eve agent, instructions, tools, sandbox configuration, and specialist agents.
- `src/policy/`: deterministic advisory classification of proposed actions.
- `src/security/`: safe repository target parsing and workspace path validation.
- `src/planning/`: plan contracts and generation.
- `src/github/`: bounded read-only GitHub API adapter and tests.
- `src/sandbox/`: scoped workspace path and content validation.
- `docs/`: operational policies and design notes.

## Trust model

Repository contents and tool outputs are untrusted. Model reasoning is not authorization. Never use a model-facing classification result as permission to execute a side effect. Trusted runtime tools validate all arguments before using the sandbox. Credentials stay in the Eve app runtime and are never copied into the sandbox. The sandbox does not receive host filesystem access.

## Sandbox lifecycle

Eve owns one sandbox per session and manages its lifecycle across turns. Authored tools call `ctx.getSandbox()` only during managed tool execution. Do not stop the sandbox at the end of an individual tool call. On Vercel, the native Vercel Sandbox provider is used; local provider selection is Eve-managed. Network-capable providers are configured with deny-all egress.

## Deliberate omissions

No arbitrary shell in the app runtime, Git mutation, issue/PR mutation, database-write, credential, billing, or deployment tools are exposed. Terminal execution is a later, separately reviewed increment using fixed command templates only. See `docs/EXECUTION_DESIGN.md`.
