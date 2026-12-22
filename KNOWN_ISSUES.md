# Known Issues
- Original file baselines are now represented by SHA-256 metadata and immutable commit references in trusted Eve session state; diff review re-fetches and verifies the original GitHub file. This removes baseline contents from the executable workspace.

- `package.json` pins `eve@1.24.0` and `ai@7.1.15` explicitly because a CI install resolved the Eve AI peer range to `ai@7.1.18`, whose tarball returned npm 404. A committed pnpm lockfile is still outstanding; CI currently uses `--no-frozen-lockfile`.

- GitHub inspection and sandbox tools compile and pass unit tests, but a live Eve session has not yet exercised them end to end.
- Public GitHub repositories can be inspected without a token; private access requires the optional fine-grained read-only `GITHUB_READ_TOKEN` in the trusted runtime.
- Directory inspection returns at most 100 entries and does not paginate.
- GitHub file inspection and staging support UTF-8 text files up to 100 KB only.
- The adapter does not yet enumerate branches, commit history, manifests automatically, or produce a complete architecture inventory.
- The Eve session workspace can stage individual files at immutable commit SHAs, store original-file digests in trusted session state, track new files, read/write working copies, and return bounded diffs for both changed and newly created files.
- Workspace operations check a 20 MB / 400-file aggregate limit using fixed filesystem measurements. This is best-effort and not atomic under concurrent tool calls; hard per-tenant quotas and serialized mutations are required before public multi-user use.
- A read-only Node dependency analyzer inventories a staged `package.json` and staged text lockfiles. It does not resolve transitive dependencies, verify package integrity, install packages, or execute lifecycle scripts.
- The read-only npm dependency planner validates root package.json/package-lock.json from one immutable commit, exact npm version pinning, registry origins, SRI metadata syntax/algorithm/length, and at most 100 lockfile packages. It does not verify downloaded artifact bytes. It returns a plan ID for future approval but does not estimate tarball sizes, download artifacts, transfer files, or install dependencies.
- The npm lockfile analyzer supports only staged npm lockfile v2/v3 JSON files. It inspects URL classes and integrity metadata shape but does not download artifacts or verify their hashes. The 100 KB workspace file limit excludes many real-world lockfiles; pnpm, Yarn, Bun, npm v1, and larger lockfiles remain unsupported for detailed lockfile inspection.
- The only project-code execution path is a fixed dependency-free Node test runner in a fresh disposable Vercel microVM. It receives only the selected repository's tracked working files, not baselines or sibling workspaces. It has deny-all network, no credentials, one vCPU/2 GB memory, a 30-second command timeout, 16 KB output caps, and is deleted after each invocation. Known credential paths are blocked before reading and high-confidence private-key/token patterns are blocked before transfer; this is not comprehensive secret detection.
- Test files remain untrusted executable code. The disposable microVM isolates their filesystem and network from the Eve runtime and sibling sandboxes. Vercel provisions 64 GB of isolated ephemeral disk; the runner does not currently enforce a smaller disk quota. Account-level concurrency/spend budgets and independent security review remain required before broader execution.
- A v3-only offline lockfile transformer and local-tarball integration test prove that npm can install locally staged tarballs offline with lifecycle scripts disabled. This is not connected to a project installer.
- A transactional npm v3 graph-acquisition coordinator and Vercel Sandbox snapshot adapter are implemented and CI-verified, but no live hosted microVM run has been performed. Bundles are stored as Vercel Sandbox snapshots with provider-defined retention (default snapshot expiry is 30 days after last use); a durable artifact registry, lifecycle/garbage collection, idempotent recovery, account-level concurrency/spend controls, and an agent-facing approval wrapper are still required.
- General project builds and third-party test frameworks are not yet supported because dependencies are not provisioned in the sandbox.
- Neither the Eve session sandbox nor the disposable test microVM has been exercised in a live deployment; no Vercel deployment or real sandbox creation has been performed.
- Persistent project memory and a durable task ledger are not implemented.
- Human approval is specified, but no side-effecting GitHub or deployment tools exist yet.
- A pnpm lockfile has not yet been committed; CI currently installs with `--no-frozen-lockfile`.
- No browser-based end-to-end test has been implemented.
