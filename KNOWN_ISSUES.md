# Known Issues

- GitHub inspection and sandbox tools compile and pass unit tests, but a live Eve session has not yet exercised them end to end.
- Public GitHub repositories can be inspected without a token; private access requires the optional fine-grained read-only `GITHUB_READ_TOKEN` in the trusted runtime.
- Directory inspection returns at most 100 entries and does not paginate.
- GitHub file inspection and staging support UTF-8 text files up to 100 KB only.
- The adapter does not yet enumerate branches, commit history, manifests automatically, or produce a complete architecture inventory.
- The sandbox can stage individual files at immutable commit SHAs, preserve protected originals, read/write working copies, and return bounded unified diffs.
- Workspace operations check a 20 MB / 400-file aggregate limit using fixed filesystem measurements. This is best-effort and not atomic under concurrent tool calls; hard per-tenant quotas and serialized mutations are required before public multi-user use.
- Arbitrary shell and project build/test commands are not exposed. Static syntax validation supports JavaScript, TypeScript, and JSON without executing repository code; it is not a project build, semantic typecheck, or test run. The only sandbox commands are fixed read-only diff and workspace-usage operations.
- The hosted Vercel Sandbox provider has not been provisioned or exercised in a live deployment; no Vercel deployment has been performed.
- Persistent project memory and a durable task ledger are not implemented.
- Human approval is specified, but no side-effecting GitHub or deployment tools exist yet.
- A pnpm lockfile has not yet been committed; CI currently installs with `--no-frozen-lockfile`.
- No browser-based end-to-end test has been implemented.
