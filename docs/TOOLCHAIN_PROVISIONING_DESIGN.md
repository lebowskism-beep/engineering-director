# Exact npm CLI Toolchain Provisioning

## Status

Implementation is integrated and CI-verified. Bundle acquisition resolves exact-version npm registry metadata, downloads the registry-selected archive, independently verifies SRI and SHA-256, and stages it as a separate toolchain record in the immutable snapshot. The offline installer rechecks the archive digest, safely extracts only validated regular files/directories outside the workspace, verifies the exact CLI version, checks the CLI and project Node engine ranges, and invokes the extracted `bin/npm-cli.js`. The tests use controlled fixtures; the real npm CLI registry archive and the full approval/microVM flow have not yet been exercised in a live hosted sandbox.

## Requirements

- Treat the root `packageManager: "npm@x.y.z"` field from the immutable source plan as the only requested npm CLI version.
- Resolve that exact version through the fixed public npm registry, never through a model-supplied URL or registry.
- Verify the registry metadata identifies package `npm` at the exact requested version.
- Accept only the default HTTPS origin `https://registry.npmjs.org`, reject redirects, omit credentials, and enforce response-size and timeout limits.
- Require strong SRI metadata from the registry package metadata, then verify the downloaded npm CLI tarball bytes before staging.
- Run the dedicated bounded npm CLI extraction preflight. Reject traversal, links, special files, duplicate/case-colliding paths, malformed archives, and mismatched package identity.
- Store the npm CLI archive separately from the project's locked dependency graph. It is a toolchain artifact, not an application dependency and must not affect the lockfile package count.
- Transfer the verified npm CLI archive only through the immutable temporary bundle snapshot.
- In the install microVM, recheck the toolchain archive digest, parse it with the pinned `entries()` parser, and manually create only regular files/directories in a fresh runtime directory outside the project workspace. Do not call generic `tar.extract()`/`tar.x()`; reject links and special files, validate every path, and create files exclusively. Then invoke the fixed `bin/npm-cli.js` entrypoint with the sandbox's Node binary.
- Check the npm CLI package's declared Node engine range against the selected Node runtime as well as checking the project's own `engines.node`.
- Preserve deny-all network, no credentials, lifecycle-script suppression, fixed npm arguments, bounded output, command timeouts, and disposable VM cleanup.
- Do not run npm's own install scripts or project-defined scripts to provision the CLI.

## Proposed flow

1. Recompute the immutable source plan and exact npm version pin.
2. Fetch `https://registry.npmjs.org/npm/<exact-version>` using a dedicated bounded metadata reader:
   - GET only, manual redirect handling, no cookies/auth/referrer.
   - 10-second timeout and 1 MiB response cap.
   - Require HTTP 200 and JSON object.
   - Require `name === "npm"`, exact `version`, valid Node engine range, `dist.tarball` on the fixed registry origin, and strong `dist.integrity`.
3. Download the `dist.tarball` with the existing fixed-origin, no-redirect, 50 MiB streaming downloader and verify the returned bytes against `dist.integrity`.
4. Pass the npm CLI archive through the dedicated isolated extraction preflight and require package identity `npm@<exact-version>`.
5. Stage the CLI archive as a dedicated toolchain record in the bundle manifest. Keep dependency package entries and their count unchanged.
6. At install time, verify the toolchain record against the approved plan and re-hash its content-addressed blob inside the fresh microVM.
7. Safely unpack only the verified npm CLI archive into a dedicated directory. The extraction implementation must enforce the same path/type/size limits as preflight and must not follow symlinks or write outside the dedicated directory.
8. Check the unpacked CLI metadata and entrypoint, then run:
   `node <trusted-npm-cli-root>/bin/npm-cli.js ci --offline --ignore-scripts --no-audit --no-fund --no-progress`
9. Run only `node --test --test-reporter=dot` as before.

## Bundle schema changes

The bundle manifest should keep two separate sections:

- `artifacts`: exactly the npm packages represented by the project's lockfile.
- `npmCli`: exact version, Node engine range, SHA-256, and compressed/expanded sizes. The registry URL and SRI are verified during trusted acquisition; the immutable snapshot hash binds the stored bytes for later installation.

The toolchain archive must not be inserted into `artifacts` or passed to the offline lockfile transformer. The plan ID already binds the exact npm version through the package manifest digest and `packageManager` field.

## Security decisions

- Registry metadata is untrusted input even when fetched over TLS. Validate every field and derive the tarball URL only from the fixed registry response after checking its exact origin and expected package/version identity.
- Never accept an arbitrary tarball URL, integrity value, npm version, or CLI entrypoint from the model at installation time.
- The acquisition approval prompt must explicitly identify the exact npm CLI version and explain that the archive is additional to the project's locked dependencies.
- The installation approval prompt must show the exact npm CLI version being invoked.
- The toolchain archive is executable code. It is integrity-verified and runs only inside the fresh deny-network microVM with no credentials.
- No lifecycle script from the npm CLI package or project dependencies may run during provisioning or installation.
- The current archive preflight rejects links. The real npm CLI tarball must pass this preflight in a hosted sandbox before the implementation can be considered live-verified. If it contains links or unsupported entries, do not weaken the general preflight; design a narrowly scoped safe extraction rule with adversarial tests.
- The runtime's Node version remains fixed to Node 24 initially. If the project or npm CLI requires another Node version, block. Node runtime provisioning is a separate future capability.

## Acceptance criteria

- Exact-version metadata parser tests: correct npm package, wrong package name, wrong version, invalid/missing engine, invalid URL, external origin, credentials, redirects, invalid JSON, oversized response, timeout, and malformed/weak/missing SRI.
- Downloader tests: SRI match/mismatch, size cap, redirect refusal, cancellation, and fixed-origin enforcement.
- Archive preflight tests: actual npm CLI tarball passes without relaxing existing safety checks; malicious traversal, symlink, hardlink, special-file, duplicate-path, oversized, and malformed fixtures fail.
- Bundle tests prove the toolchain record is separate from application dependency records and cannot be used by lockfile rewriting.
- Install tests prove the exact pinned CLI is invoked, mismatched versions block, no CLI lifecycle scripts run, no network is available, and command timeouts are enforced.
- All toolchain metadata is bound to the immutable source plan and shown in the human approval prompt.
- TypeScript, unit tests, Eve build, and independent code review pass.

## Explicit non-goals

- No arbitrary npm version range or floating `latest` tag.
- No private registry, custom registry, Git dependency, workspace protocol, or model-supplied URL.
- No Node runtime download or version switching in this phase.
- No arbitrary package scripts, project build scripts, or general shell.
- No weakening of deny-all network or lifecycle-script suppression.
- No deployment, merge, or production activation.
