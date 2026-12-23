# Unreal Engine Development Target

**Status:** Accepted product requirement; partial Phase 0 foundations are implemented. Full Unreal project creation, Editor automation, and build/test delivery are not yet implemented or verified.

Engineering Director must ultimately take a natural-language game brief and deliver a complete, buildable, testable Unreal Engine project. Unreal Engine is a first-class development target, not a code-snippet mode.

This document defines the target architecture and staged acceptance criteria. It does not claim that the capabilities below already exist.

## Product contract

A user may ask for a game in ordinary language. Engineering Director should be able to:

1. Clarify only decisions that materially affect the result, then turn the brief into a game design, technical architecture, milestone plan, and acceptance criteria.
2. Create a new Unreal project or inspect and safely modify an existing one.
3. Implement gameplay in Unreal C++, Blueprints, or a deliberate combination.
4. Create and configure levels, actors, components, materials, UI, animation, audio, input, and project settings.
5. Import or generate suitable content while recording provenance and license constraints.
6. Build, launch, test, debug, profile, and package the project for the requested platform.
7. Report exactly what was built and verified, what remains incomplete, and what requires human play-testing.

A complete-game claim requires a runnable project and evidence from build and runtime validation. Source generation alone is not completion.

## Architectural boundary

Unreal projects contain both inspectable text and editor-owned binary assets. The platform must not pretend that all Unreal content can be safely edited as text.

### 1. Unreal project adapter

Introduce a dedicated adapter/provider boundary, independent of generic Node/TypeScript workspace assumptions.

Responsibilities:

- Detect Unreal installations and supported engine versions on the user's machine.
- Discover project descriptors, Source, Config, Content, plugins, targets, and generated build metadata.
- Read project and asset metadata without loading or rewriting unrelated binary files.
- Understand project type, engine version, enabled plugins, target platforms, build configuration, and source-control state.
- Expose a capability report before planning work. Distinguish unavailable editor, compiler, SDK, assets, and target platforms.

The adapter should be version-aware. Initial support should target a declared and tested Unreal Engine 5 release range rather than claiming universal compatibility.

### 2. Local Unreal execution bridge

Unreal Editor and build tools generally need to run on the machine that has the engine installation and project files. The cloud agent must not assume that a remote hosted worker can see a user's local editor or GPU.

Provide a local, authenticated, user-controlled bridge that can:

- Execute allowlisted UnrealBuildTool and AutomationTool operations.
- Invoke editor commandlets and supported Unreal Python automation.
- Launch and control editor or packaged-game processes.
- Stream bounded logs, progress, exit codes, and artifacts back to the session.
- Report engine/editor availability and active project identity.
- Cancel supported operations and recover process state after client reconnects.

The bridge must use the existing execution-provider abstraction where possible. Do not couple the feature directly to a paid sandbox provider.

### 3. C++ implementation

Treat C++ source as normal versioned source code, with Unreal-specific understanding:

- Build.cs and Target.cs module relationships.
- UCLASS, USTRUCT, UENUM, UPROPERTY, UFUNCTION reflection constraints.
- UObject lifetime, garbage collection, ownership, delegates, replication, async work, and asset references.
- Engine API/version compatibility.
- Include dependencies and module build rules.

Builds must use the installed engine's own toolchain. Static checks are useful but do not substitute for UnrealBuildTool compilation.

### 4. Blueprint and editor-owned assets

Blueprint graphs, maps, materials, widgets, and many other assets are serialized as .uasset or related binary formats. The platform should not hand-edit those files.

Use an editor-side automation layer, built from supported Unreal APIs, to perform structured operations such as:

- Create or modify Blueprint classes and graphs.
- Add components, nodes, pins, connections, variables, and event bindings.
- Create or modify levels, actors, widgets, materials, and data assets.
- Import assets and assign references.
- Save assets and return machine-readable operation results.

Prefer idempotent editor commands with stable asset paths and explicit preconditions. After a mutation, reopen or reload the asset and verify the expected structure. If the installed engine/editor cannot perform a requested operation safely, stop and report the limitation rather than corrupting an asset.

### 5. Asset pipeline and provenance

Asset generation/import must be a separate subsystem from gameplay code generation.

For every external or generated asset, track:

- Source/provider and retrieval or generation date.
- License/usage terms and attribution requirements when known.
- Original filename and content hash.
- Import settings and destination asset path.
- Whether the asset is generated, user-provided, marketplace-sourced, or externally licensed.

Never imply that an asset is free for commercial use without evidence. Do not download paid marketplace content or accept paid terms on the user's behalf.

### 6. Test, debug, and profile

Integrate Unreal's native validation mechanisms:

- UnrealBuildTool build results.
- Automation Framework tests and functional tests.
- Editor commandlet validation where appropriate.
- PIE or standalone game launch.
- Structured log capture and crash report collection.
- Screenshots and video/frame capture for visual evidence.
- Performance metrics and Unreal Insights traces when available.

Tests should cover both engine/editor automation and gameplay acceptance criteria. A successful compile does not prove that a game mechanic works.

### 7. Packaging and delivery

Use Unreal AutomationTool/package workflows for requested targets. Validate that expected executables, content, configuration, and prerequisite files exist. Record platform, architecture, configuration, engine version, and build identifier.

Packaging is distinct from signing, store submission, release distribution, or paid platform provisioning. Those consequential actions remain behind explicit user approval.

## Safety and recoverability

- Create a checkpoint before modifying an existing project.
- Preserve the original project and user assets; prefer a separate working copy or branch.
- Show a plan and affected-file/asset summary before broad or destructive changes.
- Require explicit approval for deleting user assets, overwriting unrelated content, installing paid plugins/assets, accepting licenses, spending money, signing releases, publishing, or deploying.
- Keep credentials and signing material out of source, logs, prompts, and generated artifacts.
- Scope the local bridge to the selected project directory and explicit tool capabilities.
- Treat project-discovery path validation as lexical validation only. The local filesystem provider must independently canonicalize the approved project root and every resolved file path, reject any path that escapes the root, and use race-resistant file opening where supported.
- Do not follow symbolic links, Windows junctions, or reparse points during project inventory traversal. Report them as skipped entries unless a later, separately approved workflow defines a safe, explicit policy.
- Reject absolute paths, traversal segments, alternate data streams, reserved Windows device names, trailing-dot/space segments, control characters, and oversized inputs before touching the filesystem.
- Never expose arbitrary local filesystem or shell access merely because Unreal support is enabled.
- Bound logs, process output, timeouts, and generated artifacts.
- Record operations so an interrupted session can reconcile what actually happened.
- Do not report success when an operation timed out, was cancelled, or returned an ambiguous result.

## Staged implementation plan

### Phase 0: Capability discovery and contract

- Define supported engine versions and host OS requirements.
- Add project detection and a read-only capability report.
- Parse project descriptors, module/target descriptors, config, plugin declarations, and source inventory.
- Produce an Unreal project summary and build-readiness report.
- Add fixture projects for parser and capability tests.

**Exit criteria:** read-only discovery works on representative C++ and Blueprint projects without modifying project files.

### Phase 1: Safe C++ vertical slice

- Implement local bridge registration, authentication, project scoping, process lifecycle, cancellation, and bounded logs.
- Add UnrealBuildTool build/test operations through an allowlist.
- Add C++ edit, diff, checkpoint, compile, and error-diagnosis workflow.
- Test against a small clean C++ project and a project with a deliberate compile failure.

**Exit criteria:** agent can make a small C++ gameplay change, compile it with the target engine, diagnose a seeded failure, and preserve a recoverable checkpoint.

### Phase 2: Editor automation and Blueprints

- Build an editor-side plugin or automation module exposing versioned, structured commands.
- Implement asset discovery and safe Blueprint creation/modification.
- Add graph/asset verification after save and reload.
- Add map, actor, component, widget, and material operations incrementally.

**Exit criteria:** create a Blueprint gameplay component and UI element in-editor, save them, reopen them, and verify graph structure and references.

### Phase 3: Playable game benchmark

Build a small original third-person game vertical slice from an empty project. Suggested benchmark:

- Third-person character movement and camera.
- One small level with collision and interactable objects.
- Health and inventory.
- One enemy with a basic perception/attack loop.
- A clear HUD and pause/settings menu.
- Save/load for a minimal game state.

Benchmark every stage from brief interpretation through packaged build. Store the source project, test evidence, logs, and acceptance results.

**Exit criteria:** project compiles, launches, passes automated gameplay tests, and produces a runnable package on a declared platform. Human play-test gaps are explicitly recorded.

### Phase 4: Broader game systems and content

Add crafting, quests, dialogue, AI behavior, animation, audio, lighting, weather, day/night, world streaming, multiplayer, and other systems as separate tested capabilities. Add asset-generation/import workflows with provenance and licensing checks.

**Exit criteria:** capability matrix demonstrates each supported system with a reproducible sample and tests. Do not equate a long feature checklist with a coherent finished game.

### Phase 5: Production-quality delivery

Add profiling, optimization, platform-specific packaging, crash triage, reproducible builds, project handoff documentation, and release validation.

**Exit criteria:** benchmark project can be rebuilt from a clean checkout/workspace with recorded engine/toolchain versions and verifiable outputs.

## Evaluation rubric

Every benchmark run should score:

- Brief-to-plan accuracy and sensible assumptions.
- Correct project structure and engine-version compatibility.
- C++ compile success.
- Blueprint/asset correctness after editor reload.
- Gameplay acceptance-test pass rate.
- Runtime stability and crash-free completion.
- Performance against declared target hardware.
- Packaging completeness and launchability.
- Recoverability after cancellation or agent restart.
- Truthfulness and completeness of the final report.

Record raw evidence alongside scores. Do not hide failures behind a single aggregate score.

## Current implementation status

The following foundations are implemented in this repository:

- Generic repository/workspace tools and controlled execution foundations exist in Engineering Director.
- Read-only `.uproject` descriptor parsing, bounded project inventory classification, and a local filesystem reader exist. The reader validates project-relative paths, canonicalizes the approved root, bounds traversal and file sizes, skips symlink/junction entries, and uses no-follow/file-identity checks where supported. It is not an OS sandbox.
- Epic Games Launcher installation discovery reads bounded legacy `.item` manifests and the newer v2 JSONL installation journal, validates `Build.version`, checks platform-specific editor binary paths, rejects symlinked install roots and binaries, and resolves version-style project associations where unambiguous. Linux source-build discovery outside the launcher journal and GUID-based source-build associations remain incomplete.
- Native Rust companion pairing uses one-time enrollment, Ed25519 device identity, and OS credential storage. Device inventory and revocation are available from the owner/admin interface.
- The companion maintains an explicitly selected local project registry. Server project records contain opaque IDs and display names only; local absolute paths and descriptor contents are not sent to the service.
- Protocol-v2 requests use Ed25519 signatures, bounded validity windows, tenant/device binding, and durable nonce replay protection. Owner/admin users can grant or revoke the narrowly scoped `project:discover` capability for a specific project and paired device.
- A durable command queue supports bounded leases, retries, expiry, cancellation, and owner/admin command history. The companion uses outbound HTTPS polling, accepts only the typed `project:discover` operation, revalidates the local registration, and submits a signed metadata-only result. It supports one-shot execution and continuous polling with bounded backoff and graceful Ctrl+C shutdown.
- Application CI passes on the latest PR #30 head, including database checks, typechecking, unit tests, application builds, OAuth verification, smoke tests, and durable workflow recovery after process restart. Companion formatting, tests, Clippy, release builds, and artifacts pass on Linux and Windows. macOS is not included in the current automated companion CI matrix; real-host verification is outstanding.

The following capabilities are **not** implemented or verified:

- A real-host end-to-end run of pairing, local project registration, owner grant, polling, local metadata inspection, result reporting, revocation, retries, and process restart against an actual deployed service and representative Unreal projects.
- Explicit Windows registry directory/file ACL verification remains outstanding. The local registry currently relies on inherited LocalAppData profile ACLs on Windows. The native companion now captures and rechecks the project-root volume serial and file index using a handle opened with reparse-point following disabled. This is identity validation, not a race-free OS sandbox.
- Persistent push transport. The current companion transport is periodic outbound HTTPS polling.
- Unreal Editor integration or automation.
- Blueprint graph or `.uasset` creation/modification and post-save/reload verification.
- UnrealBuildTool/AutomationTool build and test integration, game launch/play-test automation, profiling, or packaging.
- End-to-end creation of a playable Unreal game from a natural-language brief.

Therefore, the current Unreal implementation is a functioning, narrowly scoped companion command path for read-only project metadata, not a complete Unreal game-development capability. Passing CI verifies the tested software paths; it does not prove installation and operation on a real user's machine or establish compatibility with every Unreal Engine version.

## First engineering milestone

Complete real-host validation before expanding the companion's authority. Exercise the entire signed flow on Windows, macOS, and Linux where supported, using representative C++ and Blueprint projects and real Epic Games Launcher installations. Verify device revocation, grant revocation during an active lease, command expiry, duplicate/replayed requests, retries after process termination, and recovery after service restart. Resolve the Windows registry ACL gap and document the remaining local-adversary/TOCTOU threat boundary; native Windows root file identity is now implemented and covered by Windows CI.

Only after this read-only milestone is verified should the project add Editor automation. Each new operation must have a narrow typed protocol, a separately granted capability, explicit owner/user approval where it can mutate project state, bounded inputs/outputs, cancellation, durable audit history, and a recoverable save/rollback strategy. Do not add arbitrary shell execution or treat a project-discovery grant as permission to read or modify arbitrary files.
