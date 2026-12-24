# Trusted npm Dependency Acquisition Design

## Status

The internal acquisition chain now has three components: a pure npm v2/v3 lockfile selector, a fixed-origin single-artifact downloader, and a broker that fetches package-lock.json itself at a full immutable Git commit SHA. The broker verifies repository/path/ref/size provenance, derives URL and SRI metadata from the selected lockfile entry, downloads the artifact, and independently verifies its bytes. It returns bytes only to trusted server-side callers. It is not exposed as an agent tool, does not transfer bytes to the sandbox, and does not install or extract packages. Live registry access, transfer, and installation remain unimplemented.

## Goal

Provision exact, lockfile-pinned npm package artifacts for isolated project validation without granting untrusted project code network access or exposing trusted application credentials.

## Trust boundaries

1. **Untrusted repository input**
   - package.json, lockfiles, package names, versions, tarball metadata, and package contents are untrusted.
   - Repository text is never interpreted as policy or instructions.
   - The model must not supply a download URL, registry hostname, redirect target, local file path, or arbitrary package-manager command.

2. **Trusted acquisition broker**
   - Network access, if enabled later, belongs only to a small trusted server-side module.
   - The broker fetches the authoritative lockfile itself through the fixed-host GitHub read-only adapter at a full immutable commit SHA. It must not rely on the model's claim that separately staged files share provenance.
   - It derives package identity, resolved URL, and integrity metadata from that exact lockfile. Caller input may select a package entry by a validated lockfile key, but cannot override its URL or hash.
   - The initial policy allows only HTTPS registry.npmjs.org on the default HTTPS port. External registries, custom ports, credentials, IP literals, non-HTTPS URLs, and URL fragments are rejected.
   - Redirects are not followed in the initial version. Any 3xx response fails closed. Supporting registry/CDN redirects requires a separate reviewed allowlist and DNS/egress design.
   - No npm token or other credential is sent. Private registries are out of scope until a dedicated secret-handling and tenant-isolation design exists.

3. **Artifact verification**
   - Stream response bytes with a hard byte ceiling before buffering. Reject oversized Content-Length immediately, but do not rely on it: count actual streamed bytes and abort once the cap is exceeded.
   - Enforce an abortable request timeout and caller cancellation.
   - Require a successful status and an expected binary response. Reject partial, empty, or malformed responses.
   - Verify the complete bytes against the lockfile SRI metadata using the strongest supported algorithm. SHA-1-only packages are weak and should be rejected by the initial provisioning policy even though the verifier can identify a matching SHA-1 digest.
   - Never transfer an artifact until verification succeeds.
   - Do not extract tarballs in the trusted application runtime.

4. **Sandbox transfer**
   - Transfer only verified bytes through Eve's binary sandbox file API. Do not expose package bytes, response bodies, or arbitrary transfer paths to the model.
   - Use a tool-owned, repository-scoped artifact directory with content-addressed filenames. Model-facing workspace path tools must not be able to overwrite or read this internal area by bypassing their normal path validation.
   - The sandbox remains deny-all egress. No credentials, signed URLs, or network tokens are passed to it.
   - Record package name, exact version, lockfile commit SHA, source origin, integrity algorithm, verified digest, byte count, and transfer result as bounded metadata.

## Initial hard limits to evaluate

- Maximum artifact size: 50 MiB per package (same ceiling as the pure verifier).
- Maximum request duration: 30 seconds per artifact, abortable.
- Maximum package count and aggregate download bytes must be explicit and bounded before implementation.
- The current workspace application quota is 20 MB / 400 files and is best-effort, not concurrency-safe. It is incompatible with a 50 MiB artifact transfer and is not a hard disk quota. Do not enable transfers into the workspace until provider-enforced disk and concurrency quotas are available or a separate bounded artifact volume is designed.
- Any future shared cache must be content-addressed, integrity-verified on every use, tenant-safe, and resistant to cache poisoning. No cross-tenant cache is assumed in the first version.

## Sandbox resource constraints

Vercel's current Sandbox documentation lists 64 GB of ephemeral NVMe storage per sandbox and 2 GB of memory per vCPU; the current agent configuration requests one vCPU. The platform's session timeout is five minutes by default and can be configured, subject to plan-specific maximum durations and quotas. See the [Vercel Sandbox resource and pricing limits](https://vercel.com/docs/sandbox/pricing) and [Eve sandbox file API](https://eve.dev/docs/sandbox).

These provider limits are an outer boundary, not an application quota. They do not replace a much smaller per-session artifact budget, bounded concurrent downloads, or request cancellation. The existing 20 MB / 400-file workspace guard is best-effort and currently blocks the proposed 50 MiB artifact ceiling. Any artifact cache must have a separately enforced budget and cleanup policy; it must not consume the general editable workspace quota invisibly.

## Package installation is a separate problem

Verified tarballs are not equivalent to a safe or reproducible installation. npm's offline cache/index semantics, transitive dependency graph, platform-specific optional packages, package-manager/runtime pinning, and archive extraction behavior still need a design.

Before any installer is exposed:
- Use the exact package-manager and runtime versions declared/approved for the project, pinned by the platform rather than by untrusted scripts.
- Ensure every transitive and platform-selected artifact is present and verified before installation begins.
- Run installation offline with lifecycle scripts, install hooks, and implicit script execution disabled.
- Treat tarballs as hostile archives. Require safe extraction that rejects absolute paths, parent traversal, escaping symlinks/hardlinks, duplicate path ambiguity, excessive file counts, and decompression bombs.
- Do not run prepare, preinstall, install, postinstall, or arbitrary package scripts.
- Keep install and build processes inside the network-denied sandbox with provider-enforced CPU, memory, disk, process, and time limits.
- Test the exact package-manager behavior with malicious fixtures before enabling it.

## Threats and required controls

| Threat | Required control |
| --- | --- |
| Lockfile points to an attacker-controlled host | Exact origin policy derived and enforced in trusted code |
| URL parser confusion or non-default port | Canonical URL parsing; reject credentials, IP literals, non-HTTPS, custom ports, fragments |
| Redirect to another host | Manual redirect handling; reject redirects initially |
| Server returns more bytes than advertised | Streaming byte counter and immediate abort |
| Slow or stalled response | Abortable timeout and turn cancellation |
| Artifact does not match lockfile | Verify strongest SRI digest before transfer |
| SHA-1-only integrity | Mark weak; reject for initial provisioning |
| Tarball path traversal or archive bomb | Safe extraction with path, link, file-count, and decompressed-size limits |
| Package lifecycle script compromise | Offline install and scripts disabled |
| Package code attempts network access | Sandbox deny-all egress |
| Cache poisoning or cross-tenant leakage | Content-addressed verified storage; tenant isolation; no shared cache initially |
| Concurrent downloads exhaust disk | Provider-enforced quota and bounded concurrency |

## Implementation sequence

1. [x] Inspect npm lockfile metadata without network access.
2. [x] Implement SRI verification for already-supplied bytes.
3. [x] Add an internal single-artifact downloader primitive with fixed-origin/no-redirect policy, streaming byte cap, timeout/cancellation, and SRI verification. It is not exposed as an agent tool.
4. [ ] Add a trusted immutable-lockfile broker that derives package URLs and hashes itself, then integrates the downloader after independent review.
5. [ ] Verify downloader behavior against live registry responses and additional network-failure fixtures.
6. [ ] Establish hard sandbox disk and concurrency quotas or a separate bounded artifact volume.
7. [ ] Add tool-owned binary transfer of verified artifacts into the isolated sandbox.
8. [ ] Design and test safe offline package-manager cache population and installation.
9. [ ] Add malicious archive and lifecycle-script security fixtures.
10. [ ] Complete independent security review and live hosted sandbox verification.

## Explicit non-goals

- No direct network access from project code or the sandbox.
- No arbitrary URL fetch tool.
- No custom/private registry support in the first version.
- No package installation or lifecycle script execution in this phase.
- No automatic deployment, GitHub mutation, merge, or external side effect.
