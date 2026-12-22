# Technical Debt Register

| ID | Item | Risk | Planned resolution |
|---|---|---|---|
| TD-001 | No committed lockfile yet | Dependency resolution may drift | Generate and commit pnpm lockfile after a verified install |
| TD-002 | No durable project/task store | Work history is not persisted | Design storage after core workflow contracts stabilize |
| TD-003 | GitHub inspection has not been exercised in a live Eve session | Tool discovery or API runtime behavior may differ from unit tests | Run a public-repository smoke test in a real Eve session; separately test private access when a scoped token is configured |
| TD-004 | Project command execution is not enabled | The agent can stage/edit files but cannot run project builds or tests inside the sandbox | Design fixed server-side validation commands, dependency staging, timeouts, output caps, and exit-code evidence |
| TD-005 | Directory listings are capped at 100 entries | Large folders are incomplete | Add explicit, bounded pagination with clear continuation metadata |
| TD-006 | Hosted Vercel Sandbox has not been exercised live | The Eve/Nitro feature-branch preview builds successfully, but no live sandbox or agent session has been exercised | Run a narrowly scoped, approval-gated sandbox smoke test and record actual runtime evidence |
| TD-007 | No independent security review has been completed | Sandbox and workspace boundaries have not received a separate reviewer pass | Complete a dedicated threat-model and implementation review before enabling project command execution or external writes |
| TD-008 | Eve session state is not a transactional workspace lock or idempotency ledger | Concurrent/replayed tool calls can race, duplicate sandbox work, or leave workspace metadata inconsistent | Implement a durable operation ledger, transactional writer coordination, fencing, immutable execution snapshots, and fault-injection tests |
| TD-009 | No end-user identity or tenant ownership layer | Service-level OIDC does not authorize individual customers or isolate their sessions | Select a verified identity provider and enforce owner/tenant checks on every session, stream, resume, cancel, approval, and tool operation |
| TD-010 | Dependency bundle snapshots can be orphaned by workflow replay | A snapshot can commit before its reference is durably stored; a retry may create duplicate billable artifacts | Persist an idempotent acquisition intent before snapshot creation and reconcile or clean up ambiguous commits |
