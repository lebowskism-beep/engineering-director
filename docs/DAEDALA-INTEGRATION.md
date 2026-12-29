# Daedala Integration for Apprentice

## Decision

Daedala is a planned first-class specialist capability in the final Apprentice product. It is not an orchestration engine, a general-purpose shell, or a replacement for Apprentice's authorization and durable task system.

Upstream: https://github.com/metavert-io/daedala  
License: MIT, with bundled third-party components under their respective licenses. Preserve upstream and third-party notices.  
Upstream package version at the review pin: `0.1.5`. Upstream stability: 0.x. Initial review pin: `cede4182500344191242f29bffdc4ddd250f0acb` (upstream `main` as observed 2026-12-29; signed GitHub commit). This is a review baseline, not yet a vendored dependency or installed runtime. Re-review changelog/security changes before upgrades.

## Product role

Daedala supplies procedural 3D geometry, scene graphs, physics simulation, rendering, inspection and scene-level tests. Apprentice remains responsible for user intent, planning, authorization, task state, evidence collection, artifact provenance and user control.

Expected user-facing workflow:

1. The user asks Apprentice for a 3D scene, simulation or revision.
2. Apprentice classifies the request as a Daedala specialist task and checks workspace authorization.
3. The local worker runs the approved Daedala capability against an immutable, bounded workspace snapshot.
4. Daedala validates typed operation arguments and runs only within the selected project root.
5. Apprentice collects the scene source, test results, diagnostics, render metadata and artifact hashes.
6. The result is attached to the durable task record and presented to the user. No asset is published or committed automatically.

## Initial supported capability

Expose a narrow, typed `daedala_scene` worker capability, not arbitrary MCP access.

Initial allowed operations:
- Discover operations and read their schemas/catalog.
- Inspect a named node in a scene.
- Render a named node or bounded set of nodes to a PNG.
- Run Daedala scene tests.
- Cook a scene only when the project is explicitly trusted for code execution and the task grant permits it.

Every operation must have a dedicated schema, bounded input/output, explicit workspace-relative paths, a fixed command mapping, wall-clock/resource limits and a typed result. The worker must reject unknown fields, arbitrary command strings, shell fragments, executable paths, environment overrides and unlisted operations.

Do not expose `daedala_run` as a generic pass-through. Its broader project, plugin, bake and command surface must not become a route to arbitrary host execution.

## Trust and isolation

Daedala's upstream security model states that scenes are JavaScript/TypeScript code, trusted projects and plugins can execute with the user's permissions, and its MCP server constrains file access to a configured root. Apprentice must preserve those protections and add its own boundary:

- Run through the paired local worker only; no hosted sandbox, remote tunnel or paid execution provider.
- Use an immutable snapshot in a fresh isolated runtime, never the user's live checkout.
- Set the Daedala MCP root to the task snapshot root and verify real paths after symlink resolution.
- Permit scene execution only for a project explicitly trusted by the user. Apprentice task approval is not a substitute for Daedala project trust.
- Do not allow the worker to trust projects, install/trust plugins, add projects, initialize projects, start the Daedala console, launch arbitrary page commands, or run project-defined bakes.
- Deny network access during scene execution. Do not mount home directories, credentials, SSH agents, host sockets, or unrelated files.
- Treat scene output, render metadata, logs and MCP responses as untrusted data. Apply output and artifact byte limits and hash every returned artifact.
- Record exact Daedala version/commit, Node version, worker identity, workspace revision, snapshot digest, operation, parameters, exit status, test results and artifact hashes.
- If isolation, trust state, path confinement or version verification cannot be established, return blocked. Never fall back to an unsandboxed host process.

## Runtime compatibility

Upstream requires Node.js 22.18 or later and is installed from GitHub rather than the npm registry. Linux and Windows support CPU geometry/field operations, tests, inspection, console and MCP. GPU solvers require a WebGPU adapter through Dawn (Vulkan on Linux, Direct3D 12 on Windows); upstream says GPU solvers are developed/tested on Apple Silicon and remain untested on Linux and Windows.

Therefore:
- The first capability must work in CPU-only mode.
- GPU capability is optional and must be reported from a runtime probe, not inferred from GPU model or OS.
- Windows/WSL2 and NVIDIA GPU support require explicit compatibility tests before being advertised.
- Pin the exact upstream commit and verify package/binary hashes. At the review pin, the upstream notice records `webgpu` 0.6.2 with a metadata/license-file discrepancy: its package metadata says MIT, while its bundled Dawn `LICENSE.md` is BSD-3-Clause. Preserve and distribute the BSD-3-Clause notice for the Dawn binary. The notice also records Apache-2.0 for Manifold and Rapier, plus BSD-3-Clause, MIT, ISC and OFL components. Re-audit the complete dependency tree and notices on every pin update.
- Installation and upgrades are separate, user-approved local setup actions. No automatic network package installation during a task.

## Implementation sequence

1. **Architecture recorded:** this document and ADR-0014 define Daedala as a local-worker specialist, not a hosted or unrestricted MCP tool.
2. Add a typed Daedala capability to the worker protocol, initially CPU-only and limited to discover/describe/inspect/render/test.
3. Build a local worker adapter that starts the pinned Daedala MCP server over stdio inside the isolated snapshot, validates tool schemas and filters the exposed tool set.
4. Add explicit trusted-project checks for scene execution; initially keep cook disabled until the trust proof is available end-to-end.
5. Add protocol, path traversal/symlink, hostile scene, malformed MCP response, resource exhaustion, artifact hash, cancellation, replay and tenant-boundary tests.
6. Verify CPU scenes on Windows/WSL2 and Linux. Separately evaluate WebGPU on Windows with the user's RTX 4070; do not claim GPU support until an actual test passes.
7. Add a Daedala specialist skill and user-facing capability/status surface only after the worker capability is live and evidence-backed.

## Acceptance criteria

- Daedala is pinned to an immutable reviewed revision with MIT and third-party notices preserved.
- Only typed allowlisted operations are reachable from Apprentice.
- No generic shell, arbitrary MCP passthrough, plugin installation/trust or project-defined commands are exposed.
- All work runs locally in a fresh isolated snapshot with no network or host credentials.
- Scene execution requires explicit Daedala project trust and task authorization.
- CPU-mode scene tests and rendering pass on the supported host.
- GPU support is separately demonstrated on each advertised platform.
- Returned source, diagnostics, tests, render and hashes are durably associated with the exact task and workspace revision.
- The implementation introduces $0 service spend and no paid/metered fallback.

## Upstream references

- Repository and README: https://github.com/metavert-io/daedala
- Security model: https://github.com/metavert-io/daedala/blob/main/SECURITY.md
- Third-party notices: https://github.com/metavert-io/daedala/blob/main/THIRD_PARTY_NOTICES.md
