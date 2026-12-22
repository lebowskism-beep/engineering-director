# Technical Debt Register

| ID | Item | Risk | Planned resolution |
|---|---|---|---|
| TD-001 | No committed lockfile yet | Dependency resolution may drift | Generate and commit pnpm lockfile after first verified install |
| TD-002 | No durable project/task store | Work history is not persisted | Design storage after core workflow contracts stabilize |
| TD-003 | GitHub adapter has no live Eve runtime verification | Token configuration or Eve tool discovery may fail at runtime | Configure fine-grained read-only token and run a private-repository smoke test |
| TD-004 | No isolated execution adapter | Arbitrary code execution is unsafe | Add sandbox before enabling shell/file mutation |
| TD-005 | Directory listings are capped at 100 entries | Large folders are incomplete | Add explicit, bounded pagination with clear continuation metadata |
