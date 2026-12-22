# Known Issues

- Phase 2 tools are implemented but live Eve runtime access has not been exercised; a fine-grained read-only `GITHUB_READ_TOKEN` must be configured first.
- Directory inspection returns at most 100 entries and does not paginate.
- File inspection supports UTF-8 text files up to 100 KB only.
- The adapter does not yet enumerate branches, commit history, manifests automatically, or produce an architecture inventory.
- Isolated code execution is not implemented.
- Persistent project memory and durable task ledger are not implemented.
- Human approval is specified, but no side-effecting tools or approval workflows exist yet.
- A pnpm lockfile has not yet been committed; CI currently installs with `--no-frozen-lockfile`.
- No browser-based end-to-end test has been implemented.
