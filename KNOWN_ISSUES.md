# Known Issues
- Original file baselines are now represented by SHA-256 metadata and immutable commit references in trusted Eve session state; diff review re-fetches and verifies the original GitHub file. This removes baseline contents from the executable workspace.

- `package.json` pins `eve@1.24.0` and `ai@7.1.15` explicitly because a CI install resolved the Eve AI peer range to `ai@7.1.18`, whose tarball returned npm 404. A committed pnpm lockfile is still outstanding; CI currently uses `--no-frozen-lockfile`.

- GitHub inspection and sandbox tools compile and pass unit tests, but a live Eve session has not yet exercised them end to end.
- Public GitHub repositories can be inspected without a token; private access requires the optional fine-grained read-only `GITHUB_READ_TOKEN` in the trusted runtime.
- Directory inspection returns at most 100 entries and does not paginate.
- GitHub file inspection and staging support UTF-8 text files up to 100 KB only.
- The adapter does not yet enumerate branches, commit history, manifests automatically, or produce a complete architecture inventory.
- The sandbox can stage individual files at immutable commit SHAs, preserve protected originals, read/write working copies, and return bounded unified diffs.
- Workspace operations check a 20 MB / 400-file aggregate limit using fixed filesystem measurements. This is best-effort and not atomic under concurrent tool calls; hard per-tenant quotas and serialized mutations are required before public multi-user use.
- A read-only Node dependency analyzer inventories a staged `package.json` and staged text lockfiles. It does not resolve transitive dependencies, verify package integrity, install packages, or execute lifecycle scripts.
- The npm lockfile analyzer supports only staged npm lockfile v2/v3 JSON files. It inspects URL classes and integrity metadata shape but does not download artifacts or verify their hashes. The 100 KB workspace file limit excludes many real-world lockfiles; pnpm, Yarn, Bun, npm v1, and larger lockfiles remain unsupported for detailed lockfile inspection.
- Project-code execution is disabled. A security audit found the former Node test runner could read sibling repository workspaces and modify baseline files because it shared the Eve session filesystem. The tool was removed. Re-enable only after a separate per-repository sandbox isolates project files from trusted state and sibling workspaces.
- Test files are untrusted executable code. The hosted sandbox uses deny-all network egress and receives no trusted credentials, but hard CPU/memory/process/output quotas and independent security review remain required before broader execution.
- General project builds and third-party test frameworks are not yet supported because dependencies are not provisioned in the sandbox.
- The hosted Vercel Sandbox provider has not been provisioned or exercised in a live deployment; no Vercel deployment has been performed.
- Persistent project memory and a durable task ledger are not implemented.
- Human approval is specified, but no side-effecting GitHub or deployment tools exist yet.
- A pnpm lockfile has not yet been committed; CI currently installs with `--no-frozen-lockfile`.
- No browser-based end-to-end test has been implemented.
