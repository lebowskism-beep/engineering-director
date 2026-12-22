# Technical Debt Register

| ID | Item | Risk | Planned resolution |
|---|---|---|---|
| TD-001 | No committed lockfile yet | Dependency resolution may drift | Generate and commit pnpm lockfile after first verified install |
| TD-002 | No durable project/task store | Work history is not persisted | Design storage after core workflow contracts stabilize |
| TD-003 | No GitHub adapter | Repository operations unavailable to agent | Add read-only GitHub connection in Phase 2 |
| TD-004 | No isolated execution adapter | Arbitrary code execution is unsafe | Add sandbox before enabling shell/file mutation |
