# Bob 3D Modeling Integration

## Purpose

Integrate [Bndrwe/Bob](https://github.com/bndrwe/bob) as an optional, first-class 3D modeling and rendering backend for Apprentice. Bob is a procedural solid-modeling engine and CPU path tracer designed for AI-agent use. It is not a replacement for Blender or a general-purpose sculpting application.

Upstream facts inspected on 2026-12-29:
- Repository: https://github.com/bndrwe/bob
- Default branch: main
- License: MIT (retain upstream copyright and license notices when redistributing source or binaries).
- Implementation language: Rattle; upstream describes a compact native executable with no runtime dependencies.
- Interfaces: CLI and a Python-standard-library MCP server over stdio.
- MCP tools: spec, eval, render, live_preview, inspect.
- Useful outputs: GLB, STL, OBJ, 3MF, PNG, GIF, Y4M; upstream also documents STEP, USDZ/USDA and other conversion formats.
- GLB supports Blender, three.js, Unity, Unreal and Godot workflows. STL/3MF are intended for fabrication; Bob reports watertightness and mesh diagnostics.
- Bob can produce characters, rigs, animation, materials, lighting and rendered scenes. FBX rig export requires the separate optional bob-fbx build.
- GPU rendering is a separate optional binary and is not required for the baseline integration.

## Intended Apprentice experience

A user should be able to ask Apprentice to create or revise a 3D object in natural language. Apprentice should:
1. Clarify dimensions, intended use, units, target format and any functional constraints that materially affect the model.
2. Ask Bob for the relevant language reference with `spec`; do not assume remembered syntax is complete.
3. Generate a concise, deterministic Bob `.pipe` script and preserve it as the editable source of truth in the selected tenant workspace.
4. Evaluate the script and inspect Bob's diagnostics. Repair syntax errors, unintended disconnected parts, near-miss warnings, non-watertight solids, incorrect dimensions and unexpected topology before presenting a final asset.
5. Render a low-cost preview first. Produce a final render only when requested or useful.
6. Export the requested format and provide the actual artifact path and measured file size. For GLB, optionally hand off to Blender/Unity/three.js; for printing, require watertight parts and correct units.
7. Keep source script, output files, diagnostics and revision provenance together so a user can revise the model later.

## Tool contract when a Bob runtime is available

Expose narrowly scoped Apprentice tools corresponding to Bob's MCP interface:
- `bob_spec(topic?)`: retrieve only the needed syntax reference.
- `bob_eval(script | workspace-relative path + unique edits, output format, scene/merge flags)`: build and validate a model.
- `bob_render(script | workspace-relative path, preview/final settings)`: render PNG or supported animation.
- `bob_inspect(workspace-relative mesh path)`: inspect an existing STL/OBJ.
- `bob_live_preview` is optional and should be enabled only when the host can safely manage and terminate a long-lived local preview process.

All file paths must be normalized and confined to the active tenant workspace's dedicated modeling directory. Reject traversal, absolute paths, symlinks escaping the root, control characters, oversized scripts, unsupported extensions and output paths outside that directory. Bound stdout/stderr, render dimensions, samples, frames, wall time, CPU/memory and output bytes. Treat Bob output and imported assets as untrusted data. Do not expose arbitrary shell, environment variables, network access, or general-purpose subprocess arguments through these tools.

For every invocation, record the workspace/session identity from verified runtime context, Bob binary version and SHA-256, upstream source/release reference, script digest, input asset digests, tool arguments, exit status, diagnostics, output digests and byte sizes. Use idempotent operation IDs and the workspace writer lease for file-producing calls. Do not overwrite user artifacts without explicit approval; prefer versioned output names.

## Runtime and security gate

**The Bob engine is not yet runtime-integrated in Apprentice.** The current default Eve workspace sandbox is JustBash with automatic installation disabled. The existing project-execution path is opt-in, metered Sprites/Vercel infrastructure and is not authorized under the current $0 policy. Bob's upstream MCP server uses stdio and launches a native Bob executable; merely adding an MCP configuration, a prompt, or this document does not make that executable available to Eve.

Therefore:
- Do not claim that Apprentice can currently execute Bob, render models, or return validated 3D artifacts.
- Do not install a binary into the Eve host process, execute Bob in the shared Eve process, enable network access, enable metered infrastructure, or use a paid provider as a workaround.
- Do not download or execute a moving `latest` binary. When a runtime is approved, pin a specific upstream release and platform artifact, verify its SHA-256 against the upstream release manifest, record the version, and test the binary in the isolated runner.
- Prefer the upstream MCP server as the protocol reference. The first safe runtime implementation may use its exact tool contract through a supervised isolated MCP stdio process, or a tightly allowlisted Bob CLI adapter. Do not build a generic remote-MCP or arbitrary-process feature solely for Bob.
- Reuse the existing no-network isolated execution design only if it can run the native binary without a paid service. If not, report the blocker rather than weakening the execution boundary.
- Any new hosted runner, provider, external service, material spend, production configuration change, or credential change requires separate explicit operator approval.

## Acceptance criteria

The integration is not complete until all of the following are demonstrated on the exact tested commit:
1. Bob binary is pinned and checksum-verified in the isolated runner.
2. Apprentice discovers and uses the Bob capability through a real Eve tool invocation, not a mocked helper alone.
3. A natural-language request creates a source `.pipe`, evaluates it, repairs a deliberately introduced modeling error, and produces a verified GLB.
4. Bob diagnostics are parsed and preserved; a deliberately non-watertight or disconnected sample is not falsely reported as valid.
5. A preview render is returned and its output path, dimensions and bytes are verified.
6. Workspace path confinement, tenant isolation, resource limits, cancellation, timeout, idempotency and artifact overwrite protections have tests.
7. A sample GLB opens in a downstream consumer or passes an independently implemented structural check. A successful Bob exit alone is not proof of downstream compatibility.
8. Unit, integration and E2E checks pass. Clearly distinguish mocked protocol tests from live runtime tests.

## Upstream references

- Source and license: https://github.com/bndrwe/bob
- MCP server contract: https://github.com/bndrwe/bob/blob/main/tools/mcp/README.md
- Agent modeling skill: https://github.com/bndrwe/bob/blob/main/skills/bob/SKILL.md
- Blender importer: https://github.com/bndrwe/bob/tree/main/tools/blender
