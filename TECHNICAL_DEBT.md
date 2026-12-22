# Technical Debt Register

| ID | Item | Risk | Planned resolution |
|---|---|---|---|
| TD-001 | No committed lockfile yet | Dependency resolution may drift | Generate and commit pnpm lockfile after a verified install |
| TD-002 | No durable project/task store | Work history is not persisted | Design storage after core workflow contracts stabilize |
| TD-003 | GitHub inspection has not been exercised in a live Eve session | Tool discovery or API runtime behavior may differ from unit tests | Run a public-repository smoke test in a real Eve session; separately test private access when a scoped token is configured |
| TD-004 | Project command execution is not enabled | The agent can stage/edit files but cannot run project builds or tests inside the sandbox | Design fixed server-side validation commands, dependency staging, timeouts, output caps, and exit-code evidence |
| TD-005 | Directory listings are capped at 100 entries | Large folders are incomplete | Add explicit, bounded pagination with clear continuation metadata |
| TD-006 | Hosted Vercel Sandbox has not been exercised live | CI validates Eve build but not real sandbox provisioning or tool calls | Run a gated smoke test after a Vercel preview environment is explicitly authorized |
| TD-007 | No independent security review has been completed | Sandbox and workspace boundaries have not received a separate reviewer pass | Complete a dedicated threat-model and implementation review before enabling project command execution or external writes |
