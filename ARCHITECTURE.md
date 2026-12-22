# Architecture

## Current phase

Phase 2 provides bounded, read-only GitHub repository inspection. Public repositories can be inspected without credentials; an optional fine-grained token supports private repositories. Default Eve tools remain disabled, and only explicitly authored tools are exposed.

Phase 3 adds scoped workspace file operations, immutable-commit GitHub file staging, trusted session-state baseline metadata, and bounded diff review through Eve's native session sandbox. Project-code execution is disabled pending per-repository sandbox isolation. Terminal execution, Git writes, GitHub writes, merge, and deployment remain out of scope.

## Boundaries
- **Eve runtime:** durable sessions, typed tools, subagents, and human-in-the-loop capabilities.
- **Policy layer:** deterministic advisory classification of proposed actions. Side-effecting tools must enforce policy server-side.
- **Planning layer:** structured project plans and acceptance criteria.
- **Repository boundary:** validates GitHub repository identifiers and performs bounded GET-only API calls.
- **Inspection boundary:** repository metadata, directory listings (maximum 100 entries), and UTF-8 file reads (maximum 100 KB).
- **Sandbox boundary:** Eve-owned per-session workspace accessed by authored tools through `ctx.getSandbox()`; the Vercel provider uses deny-all network policy.
- **Workspace boundary:** fixed repository-scoped paths, bounded text reads/writes, and traversal rejection.
- **Staging boundary:** trusted runtime fetches regular UTF-8 text from GitHub at a validated immutable commit SHA, writes only the working copy into the sandbox, and stores baseline digest/commit metadata in Eve's trusted session state.
- **Diff boundary:** trusted runtime re-fetches the original file at the stored immutable commit, verifies its digest, then passes the original content to a fixed `diff -u` command without writing a baseline file into the workspace; output is capped at 220 KB.
- **Validation boundary (future):** fixed allow-listed project commands with captured exit codes and bounded output.
- **Change review boundary:** bounded diff returned for human review; no automatic push or merge.
- **Human approval boundary:** consequential actions wait for explicit approval.

## Modules
- `agent/`: Eve agent, instructions, tools, sandbox configuration, and specialist agents.
- `src/policy/`: deterministic advisory classification of proposed actions.
- `src/security/`: safe repository target parsing.
- `src/planning/`: plan contracts and generation.
- `src/github/`: bounded read-only GitHub API adapter and tests.
- `src/sandbox/`: scoped workspace path, content validation, immutable staging, and tests.
- `docs/`: operational policies and design notes.

## Trust model

Repository contents and tool outputs are untrusted. Model reasoning is not authorization. Never use a model-facing classification result as permission to execute a side effect. Trusted runtime tools validate all arguments before using the sandbox. Credentials stay in the Eve app runtime and are never copied into the sandbox. The sandbox does not receive host filesystem access.

## Sandbox lifecycle

Eve owns one sandbox per session and manages its lifecycle across turns. Authored tools call `ctx.getSandbox()` only during managed tool execution. Do not stop the sandbox at the end of an individual tool call. On Vercel, the native Vercel Sandbox provider is used with deny-all egress; local development explicitly uses Eve's constrained just-bash provider.

## Deliberate omissions

No arbitrary shell in the app runtime, Git mutation, issue/PR mutation, database-write, credential, billing, or deployment tools are exposed. Terminal execution is a later, separately reviewed increment using fixed command templates only. See `docs/EXECUTION_DESIGN.md`.
