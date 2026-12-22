# Trusted Offline npm Dependency Installation

## Status

Implemented prototype with strict release blockers. The current branch adds a deterministic npm lockfile v3 transformer, a no-network offline-install integration test, bounded archive preflight, transactional graph acquisition, and separate every-call approval-gated Eve tools for acquisition and offline installation/testing.

The coordinator is wired to an internal Vercel Sandbox snapshot adapter. The adapter creates a fresh deny-network microVM, transfers verified artifacts, runs archive preflight without extraction, and commits the bundle as a snapshot. An internal installer restores that snapshot into another fresh deny-network microVM, verifies bundle provenance and artifact SHA-256 values, checks the exact Node/npm toolchain, rewrites a disposable lockfile, runs offline npm installation with lifecycle scripts disabled, and executes only the fixed Node test command. CI typecheck, unit tests, and Eve build pass; live hosted microVM execution has not been verified. Separate acquisition and installation tools now require Eve's always-on human approval policy. No general build command is enabled. The archive parser is never called in the trusted Eve application process.

## Intended flow

1. **Plan from immutable source.** Fetch root `package.json` and `package-lock.json` at the same full Git commit SHA. Validate repository/path/ref provenance, exact npm version pin, package graph, registry origin, and SRI metadata. Bind the plan identifier to the repository, commit, and both file digests.
2. **Revalidate the working snapshot.** Before acquisition, require the staged working `package.json` and `package-lock.json` to match the approved plan digests. Do not silently install a dependency graph different from the one the user approved.
3. **Acquire in trusted code.** Derive every URL and SRI value from the immutable lockfile. Fetch only from `https://registry.npmjs.org`, reject redirects, omit credentials, enforce per-artifact and aggregate byte budgets, and independently verify each artifact's bytes.
4. **Preflight archives.** The current library uses pinned `tar@8.1.12` to enumerate entries without extracting. It bounds gzip expansion, decompression ratio, entry count, file bytes, path length/depth, and metadata size. It rejects traversal, absolute/outside-package paths, duplicate/case-colliding paths, symlinks, hard links, special files, malformed archives, and missing/invalid `package/package.json` identity. It returns package name/version so the acquisition coordinator can compare the tarball identity with the immutable lockfile entry.
5. **Transfer to a disposable microVM.** Use a fresh Vercel Sandbox with deny-all network access, no credentials, bounded CPU/memory/time, and only the selected project's approved files and verified tarballs. Never put registry credentials in the VM.
6. **Create a disposable offline lockfile.** For npm lockfile v3, replace only each package entry's `resolved` URL in the VM copy with a deterministic local `file:` path under `.engineering-director/artifacts/`. Preserve SRI metadata and all other lockfile fields. Never modify the user's source lockfile.
7. **Install offline with scripts disabled.** Use only a server-authored command equivalent to `npm ci --offline --ignore-scripts --no-audit --no-fund --no-progress`. Do not run `npm test`, `npm run`, `npx`, or project-defined scripts. Use the fixed Node built-in test runner instead.
8. **Report and destroy.** Return bounded install/test results, package counts, byte totals, and limitations. Delete the disposable microVM after the invocation, including failure paths.

## Approval contract

The acquisition and installation tools use Eve's native every-call human approval policy, not a model-generated boolean. The acquisition prompt identifies the repository, immutable commit, exact plan identifier, package list, package manager/runtime, and resource budget. The installation prompt identifies the verified bundle, project target, package count, skipped scripts, and fixed commands. The tool re-fetches and recomputes the plan after approval and rejects any mismatch before acquisition; the installer revalidates the bundle and workspace after approval.

Approval is bound to the exact tool input. It is not a substitute for authorization, source revalidation, idempotency, resource limits, or recovery checks. Use an every-call approval policy for acquisition and installation; do not remember approval across different plans.

## Current implementation

- `createOfflineNpmLockfile` accepts npm lockfile v3 and a complete set of package-key to SHA-256 artifact references.
- It validates each selected package through the existing strict immutable-lockfile entry selector.
- It derives internal artifact paths from SHA-256 digests; callers cannot provide arbitrary filesystem paths.
- It requires exactly one artifact reference for every non-root package entry, rejects duplicate/unknown references, and caps the graph at 100 packages.
- It preserves integrity metadata and package fields while changing only the disposable copy's `resolved` fields.
- A CI integration test creates a tiny local tarball, installs it with `npm ci --offline --ignore-scripts`, loads the installed module, and proves its `postinstall` marker was not created. The test uses no external registry or network access.
- `acquireNpmDependencyBundle` fetches the manifest and lockfile from one immutable commit, recomputes the plan and matches the supplied plan ID before side effects, then downloads packages sequentially from the fixed registry. It independently re-verifies SRI bytes and sends each artifact to an injected transaction for isolated archive preflight and staging.
- The coordinator checks preflight SHA-256, compressed size, package name, and package version against the downloaded bytes and lockfile entry. It enforces a 200 MiB aggregate compressed-byte budget and 500 MiB aggregate expanded-byte budget, and commits only after every package passes.
- Pre-commit download, integrity, preflight, budget, and cancellation failures trigger transaction rollback. Successful commit is the irreversible boundary; receipt validation happens afterward and does not attempt to roll back an already committed bundle.
- The current transaction adapter creates a disposable Vercel Sandbox microVM with deny-all network, one vCPU, no credentials, a 10-minute session limit, and a 30-second archive-preflight command limit. It stages content-addressed tarballs, preflights each archive without extraction, writes a package manifest, and commits the entire bundle as a sandbox snapshot. Rollback stops the disposable VM. The adapter is not yet live-hosted-verified, and snapshot retention is provider-managed (default expiry is 30 days after last use).

## Explicit limits and blockers

- Offline lockfile rewriting currently supports npm lockfile v3 only. The planner can inspect v2 and v3, but an eventual installer must either implement and test v2 rewriting or block v2 plans.
- The planner's 100-package cap is not an aggregate download-size budget. A separate aggregate byte cap and per-account concurrency/spend controls are mandatory.
- A 50 MiB per-artifact download cap does not constrain expanded archive size. The preflight caps each expanded tarball at 100 MiB, but aggregate expanded-size budgets and hard disk/resource limits are still required.
- The 100 KB GitHub file-read/staging limit excludes many real-world package lockfiles. A bounded large-file acquisition path is required before ordinary repositories are supported.
- The installer checks the runtime's Node engine and exact npm version and blocks on mismatch. Exact npm CLI provisioning remains unimplemented, so supported projects are limited to the npm version already present in the Node 24 sandbox image.
- Projects requiring native build steps or install lifecycle scripts may not work with scripts disabled. The system must report this instead of silently enabling scripts.
- `.npmrc`, workspace protocols, git dependencies, local links, custom registries, and package-manager-specific lockfile flags remain unsupported.
- The agent-facing installer requires the sandbox image's npm version to exactly match the `packageManager` pin and its Node version to satisfy the `engines.node` range; the current image is fixed to Node 24 and no exact npm CLI provisioning exists yet. Runtime version checks and artifact hash checks have 5-second command limits, offline npm installation has a 3-minute command limit, and the Node test command has a 30-second limit within the 10-minute sandbox session. Mismatches block installation. Both acquisition and installation tools require a new human approval on every call.
- No general build command or user-defined package script is enabled. The only post-install project code execution is the fixed Node built-in test runner.
- The current snapshot is temporary bundle storage, not a durable artifact registry; default snapshot expiry is 30 days after last use. Lifecycle/garbage collection, idempotent recovery, live approval/microVM verification, end-to-end workspace provenance verification, account-level concurrency/spend controls, and live hosted verification remain open.

## References

- [npm ci](https://docs.npmjs.com/cli/commands/npm-ci/)
- [npm install configuration: ignore-scripts](https://docs.npmjs.com/cli/using-npm/config/#ignore-scripts)
- [Eve human-in-the-loop approvals](https://eve.dev/docs/human-in-the-loop)
