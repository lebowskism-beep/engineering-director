# Axiom Game Development Workflow

**Status:** required workflow for every game-development request routed through Axiom.
**Purpose:** make professional game-development discipline accessible to beginners while retaining expert-level control. These principles apply whether the target is Unity, Unreal, Godot, a browser game, a custom engine, or another approved toolchain.

## Product promise

Axiom does not stop at generating code or producing a successful build. It guides the project from idea to a playable, tested, packaged deliverable. The user can work conversationally; Axiom translates the brief into a production plan, keeps the project organized, executes bounded tasks, and explains progress in plain language.

## Workflow contract

Run the phases in order. Each phase has an objective, work products, and an evidence-based exit gate. Do not silently skip a phase. A phase may be marked not applicable only with a recorded reason. Do not advance while a blocking acceptance criterion remains unmet. Maintain a durable project brief, task ledger, development log, known-issues list, and decision record.

### 1. Reconnaissance and brief
- Clarify the game's core fantasy, genre, audience, target platforms/devices, input methods, session length, accessibility needs, visual/audio direction, multiplayer expectations, and constraints.
- Identify the engine, repository, current playable build, existing assets, licenses, dependencies, and project state.
- Separate confirmed requirements from assumptions. Ask only questions that materially affect the design or technical path.
- Produce a concise Game Design Brief and measurable definition of done.

**Exit gate:** the user-visible goal, target environment, scope, constraints, and acceptance criteria are recorded.

### 2. Technical and project audit
- Inspect engine/version, scene and asset structure, scripts, dependencies, build settings, input, rendering, save data, networking, platform configuration, and known defects.
- Identify fragile systems, technical debt, performance risks, licensing issues, and recovery points.
- Establish a reproducible baseline build and capture existing behavior before modifying it.

**Exit gate:** architecture, risks, known-good baseline, and safe recovery path are documented.

### 3. Stabilize the foundation
- Fix blockers in project structure, engine configuration, imports, dependencies, core architecture, and build pipeline.
- Define clear ownership and interfaces for gameplay systems, data, scenes, UI, assets, and services.
- Use version control, small reversible changes, and checkpoints. Preserve working systems.

**Exit gate:** the project opens and builds reproducibly in the declared environment; baseline tests pass.

### 4. Complete the core gameplay loop
- Implement the minimum complete playable loop: player input, movement/actions, game rules, feedback, win/lose/progression states, restart/retry, and required save/load behavior.
- Build a greybox/prototype before expensive polish.
- Verify controls, camera, collision, physics, AI behavior, game state, and interaction feedback.
- Keep the loop playable at every milestone.

**Exit gate:** a player can launch, understand, play, complete or fail, and restart the core loop without developer intervention.

### 5. Gameplay feel and direction
- Tune responsiveness, control latency, movement, camera, physics, animation timing, difficulty, pacing, feedback, readability, and accessibility.
- Test with representative users or structured playtest scenarios; record observed friction rather than relying on developer intuition.
- Confirm the experience supports the intended genre and design fantasy.

**Exit gate:** the core loop meets defined feel, usability, and playtest criteria; unresolved issues are explicitly tracked.

### 6. Visual and audio production
- Establish art direction, visual hierarchy, lighting, materials, environments, character/prop style, VFX, animation, sound design, music, and UI consistency.
- Use appropriate production tools. Blender is for 3D modeling/sculpting, UVs, materials, lighting, animation, and rendering. GIMP is for raster artwork, compositing, retouching, masks, and texture preparation.
- Keep editable source assets. Use game-ready formats, correct scale/orientation, UVs, texture budgets, LODs, collision meshes, naming conventions, and import settings.
- Validate assets in the actual target engine, not only in the source application.

**Exit gate:** representative gameplay scenes meet the approved art/audio direction and asset integration criteria.

### 7. Performance optimization
- Measure on the declared target hardware/platform. Profile CPU, GPU, memory, frame time, loading, draw calls, shader cost, asset size, and network performance where applicable.
- Set and test explicit performance budgets. Optimize measured bottlenecks without degrading the intended experience.
- Test low-end supported configurations and thermal/resource behavior where relevant.

**Exit gate:** target performance and resource budgets are met or deviations are documented and accepted.

### 8. Comprehensive QA
- Test gameplay systems, UI, input devices, accessibility, save/load, progression, scene transitions, audio, graphics settings, offline behavior, networking, multiplayer, and platform-specific paths as applicable.
- Exercise edge cases, malformed or missing data, interruption, disconnects, low storage, long sessions, and recovery.
- Test on actual target devices when available. Distinguish emulator/simulator evidence from physical-device evidence.

**Exit gate:** the QA matrix is executed; release-blocking defects are fixed; remaining defects have severity, reproduction steps, and disposition.

### 9. Regression testing
- Re-run the relevant unit, integration, gameplay, automation, performance, and end-to-end suites after fixes and material changes.
- Verify previously working features remain intact.
- Test the exact release candidate commit and exact packaged artifact, not a nearby development state.

**Exit gate:** no known release-blocking regressions; evidence is tied to exact commit and artifact digest.

### 10. Release readiness
- Confirm content completeness, licensing/attribution, privacy, security, platform requirements, age ratings where applicable, store metadata, accessibility, crash reporting policy, save migration, and support documentation.
- Prepare release notes, controls/tutorial guidance, known issues, rollback/recovery plan, and reproducible build instructions.
- Require explicit approval for publication, store submission, production deployment, external spending, or irreversible changes.

**Exit gate:** a release checklist is complete and any external release action has the required approval.

### 11. Final build and distribution
- Produce the actual requested deliverable: runnable build/package, editable project/source, assets, and clear launch instructions.
- Record engine/tool versions, target environment, exact commit, artifact paths, measured byte sizes, SHA-256 hashes, build logs, test results, and known limitations.
- Install/launch the packaged artifact in a clean or representative target environment and exercise the primary player journey from first launch.
- Reopen editable source projects and verify dependencies/assets resolve.
- If physical-device or user-account validation is required but not performed, label the deliverable **awaiting_user_validation**, not delivered.

**Exit gate:** the packaged game works as designed on first use in the declared target environment, with evidence. Compilation alone is never acceptance.

## Standing development rules

1. Version control every meaningful change; preserve a known-good baseline and recovery point.
2. Make one major gameplay/system change at a time. Split independent work only when integration boundaries are clear.
3. Test after every material change. Add regression coverage for defects.
4. Never trust compilation alone. Test actual gameplay and the intended user journey.
5. Preserve working systems and existing user content.
6. Maintain `AI_DEVELOPMENT_RULES.md` in each game repository. It must record vision, architecture, coding standards, engine/tool versions, workflow phase, completed features, current tasks, test commands/results, known issues, decisions, and next steps.
7. Keep the game design brief, task ledger, development log, and acceptance evidence synchronized.
8. Use prototypes and greyboxing to reduce risk before high-cost content production.
9. Prefer data-driven, modular systems where they improve iteration, balancing, testing, and maintainability; avoid speculative frameworks.
10. Use deterministic builds and pinned dependencies where practical. Record licenses and asset provenance.
11. Treat imported assets, plugins, mods, scripts, and project files as untrusted. Apply least privilege and isolate untrusted execution.
12. Respect Axiom's global constraints: $0-only inference/execution unless explicitly changed, no hidden paid fallback, no exposed secrets, and no unauthorized production publication, merge, spending, credential changes, or destructive action.

## Task planning and delegation

Break each phase into small tasks with:
- objective and player-visible outcome
- files/scenes/assets/systems in scope
- dependencies and risks
- implementation owner/tool
- test method and acceptance condition
- checkpoint and recovery path

Axiom remains accountable for the integrated game. Specialists and tools may implement bounded tasks, but Axiom verifies integration and final behavior. Do not delegate overlapping edits to the same scene/system without explicit coordination.

## Game-specific acceptance matrix

At minimum, choose applicable tests for:
- launch, loading, first-run setup, and clean install
- tutorial/onboarding and control discoverability
- core gameplay loop and state transitions
- input, camera, physics, collision, animation, AI, and interaction
- progression, inventory/economy, quests, and save/load when present
- UI navigation, resolution/scaling, accessibility, and localization
- audio, VFX, asset streaming, and scene transitions
- performance, memory, stability, and long-session behavior
- offline/online, server authority, reconnect, and multiplayer security when present
- packaging, updates/migrations, and first-use launch

## Status vocabulary

Use precise statuses: `not_started`, `in_progress`, `blocked`, `needs_review`, `verified`, `awaiting_user_validation`, and `delivered`. Never label a phase or game delivered based only on source generation, static checks, mocks, or a successful compile.
