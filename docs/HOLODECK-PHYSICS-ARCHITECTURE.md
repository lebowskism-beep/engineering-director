# Axiom Holodeck and Physics Architecture

**Status:** Approved product direction and architecture contract. This document does not claim that the holodeck or any physics backend is implemented.

## Product requirement

The Axiom Holodeck is an interactive 3D creation, exploration, engineering, and simulation environment. It must create scenes from natural-language instructions, let users inspect and edit them spatially, run simulations, and turn validated work into real deliverables.

Physics is a first-class subsystem, not a visual effect. The platform must distinguish a visually plausible effect from a numerically validated simulation and must never label a result accurate without stating its model, assumptions, solver, resolution, validation evidence, and known limitations.

## Architecture decision

Use a renderer-independent simulation core with pluggable, domain-specific physics backends.

- The scene graph owns visual entities, materials, cameras, lights, and user interaction.
- A physics world owns physical bodies, colliders, constraints, materials, forces, and simulation state.
- Stable entity IDs map visual entities to physics entities. Rendering transforms are synchronized from authoritative physics state; rendering must not silently overwrite simulation state.
- A typed simulation adapter interface exposes capabilities, units, coordinate conventions, supported solver modes, determinism guarantees, precision, checkpointing, and validation suites.
- A simulation coordinator selects a backend only when its declared capabilities meet the requested task. It records why that backend was selected.
- Backends run in isolated workers or processes with resource limits, cancellation, bounded inputs, and no implicit network or paid-service dependency.
- Every run stores an immutable input scene/model digest, backend and version, solver configuration, units, initial conditions, random seeds where applicable, timestep/mesh resolution, output digest, validation report, and provenance.

## Initial backend strategy

### Interactive browser and game physics

**Primary candidate: Rapier 3D (@dimforge/rapier3d).**

Use for real-time interactive rigid-body simulation in the browser: collision detection, gravity, forces, impulses, friction, restitution, sensors, joints, and snapshots. Rapier is written in Rust, provides official JavaScript/WebAssembly bindings, is open source, and documents optional cross-platform deterministic execution. The exact package/version and license must be pinned and checked by dependency policy before integration.

Rapier is the initial default for responsive holodeck interaction, not a claim of engineering-grade accuracy for every domain. Use fixed simulation timesteps, explicit solver settings, stable creation order, and replayable initial conditions. Rendering frame rate must be decoupled from the physics timestep.

**Alternative candidate: Jolt Physics.**

Evaluate Jolt for large, multithreaded game/VR scenes and compare performance, stability, browser/WASM viability, supported features, license, and maintenance before admission. Do not maintain two active real-time engines without benchmark evidence that both provide material value.

### Robotics and articulated mechanisms

**Specialist candidate: MuJoCo.**

Use for articulated bodies, contact-rich robotics, biomechanics, actuators, control experiments, inverse dynamics, and policy training/evaluation. It is a separate simulation backend, not a replacement for the browser real-time engine. Prefer native isolated execution for demanding runs; browser/WASM preview may be used where appropriate. Record model format (MJCF/URDF), solver/integrator, contact settings, and version.

### Multibody, vehicle, flexible-body and multiphysics engineering

**Specialist candidate: Project Chrono.**

Evaluate for vehicle dynamics, constrained multibody systems, flexible bodies/finite elements, granular dynamics, and fluid-solid interaction. Use isolated native execution for workloads that need its C++ ecosystem and specialized modules. Its modules are selected by explicit capability matching, not by a generic "physics" label.

### Further domain solvers

The adapter registry may add dedicated CFD, finite-element, electromagnetics, thermodynamics, acoustics, orbital mechanics, or other domain solvers. Candidate examples must undergo the same provenance, license, security, compatibility, benchmark, and $0-cost admission process as all other capabilities. A graphics shader or particle effect is never a substitute for a scientific solver.

## Fidelity profiles

Every simulation request must resolve to a named profile and expose it to the user:

1. **Interactive**: responsive gameplay and spatial interaction. Approximate methods are allowed when clearly identified.
2. **Real-time engineering preview**: more conservative settings and diagnostics, but still exploratory and not certified.
3. **High-fidelity study**: domain solver, documented numerical method, resolution/convergence study, reference comparisons, and quantified error where available.
4. **Validated engineering analysis**: only available for a domain and configuration with an established validation protocol, traceable reference data, reviewable assumptions, and explicit acceptance criteria. Never imply certification or regulatory approval.

A user can ask for accurate physics; Axiom must clarify the physical domain and intended decision before selecting a fidelity profile if those materially change the method.

## Numerical and physical integrity requirements

- Use SI units internally by default, with explicit unit metadata and safe conversions at import/export boundaries.
- Define coordinate system, handedness, gravity vector, origin, scale, and reference frame per scene.
- Reject dimensionally invalid inputs and surface missing physical parameters rather than inventing them silently.
- Use fixed timesteps for real-time simulation, with explicit substeps and stability diagnostics. High-fidelity solvers choose appropriate adaptive/fixed stepping as supported.
- Track mass, center of mass, inertia tensors, contact material properties, damping, constraints, and boundary conditions explicitly.
- Support collision geometry separate from render meshes, with visible collision-shape inspection.
- Expose solver residuals, convergence status, timestep/mesh sensitivity, energy and momentum diagnostics where physically applicable.
- Record approximations such as simplified collision meshes, idealized materials, incompressible assumptions, turbulence models, contact regularization, or reduced-order models.
- Distinguish numerical determinism from physical accuracy. Identical replay is useful but does not prove that the model represents reality.
- Never hide instability, divergence, solver failure, or out-of-domain conditions behind smooth animation.

## Validation and acceptance gates

A backend is not admitted merely because a demo looks convincing.

Each backend must provide:
- Unit tests for adapter mappings, units, coordinate frames, lifecycle, snapshots, and failure handling.
- Analytic benchmark cases with known solutions (for example free fall, constant acceleration, projectile motion, pendulum limits, rigid-body momentum, and simple oscillator cases where supported).
- Reference benchmark comparisons for the claimed domain.
- Timestep, mesh, and solver-parameter sensitivity or convergence tests appropriate to the method.
- Energy, momentum, constraint, and residual checks where applicable.
- Repeatability tests, with determinism claims limited to the exact documented platform/build/configuration.
- Performance and resource ceilings on supported target hardware.
- A machine-readable validation report tied to exact input, backend version, configuration, and output digests.

Numerical tolerances must be defined per benchmark and domain, justified, and version-controlled. Do not use one universal tolerance for all physics.

A failed or missing validation gate means the backend remains experimental or unavailable for that fidelity profile. Axiom must show the limitation and must not promote the result as validated.

## Holodeck interaction model

The user can ask Axiom to build or change a world in natural language, then inspect and manipulate it directly. Every editable object has a visual representation and, where applicable, a separate physical representation. The user can inspect mass, dimensions, material, collision shape, constraints, forces, velocity, acceleration, and simulation diagnostics.

The interface should include:
- Build, inspect, select, transform, duplicate, and delete.
- Run, pause, step, reset, and replay.
- Force/torque and constraint inspection.
- Collision geometry and contact visualization.
- Unit and coordinate-frame display.
- Simulation profile and backend selection with plain-language explanations.
- Timeline and measurable telemetry.
- Export of scene, source model, simulation configuration, results, and validation report.

AI-generated edits are proposed as structured scene/model changes, validated against schemas and safety limits, previewed, and applied transactionally. Undo/redo and versioned snapshots are mandatory.

## Safety, cost, and authority

- Preserve Axiom's $0-only execution requirement. No paid cloud solver, metered GPU, trial quota, or silent fallback. If local capacity is insufficient, queue, reduce scope with user consent, or report that the run cannot proceed.
- Simulation code and imported models are untrusted. Run them with resource limits and isolation; do not execute arbitrary scene scripts in the main application process.
- Candidate plugins and backends receive no additional authority merely by being discovered or installed.
- No external actuation, physical device control, production deployment, spending, credential changes, destructive operations, or irreversible actions without the existing explicit authorization.
- Results used for safety-critical, medical, structural, or regulated decisions require qualified human review and domain-specific validation. The Holodeck is not a substitute for certification or professional engineering judgment.

## Delivery sequence

1. **Scene foundation**: scene document schema, stable entity IDs, renderer, asset import/export, undo/redo, camera/navigation, persistence.
2. **Interactive physics**: Rapier adapter, fixed-step simulation worker, rigid bodies, colliders, forces, materials, joints, snapshot/replay, diagnostics.
3. **Physics verification**: analytic benchmarks, replay tests, numerical tolerance policy, visible simulation report.
4. **Agentic scene authoring**: natural-language-to-scene proposals, structured edits, validation, undo, agent task orchestration, artifact packaging.
5. **Specialist simulation adapters**: MuJoCo and Project Chrono evaluations and isolated integrations, each with domain benchmarks.
6. **Advanced solvers**: admit CFD, FEA, and other solvers only when user demand, licensing, resource feasibility, and validation evidence justify them.
7. **First-run acceptance**: a clean environment must launch the holodeck, load a sample world, run and replay a benchmarked simulation, demonstrate interactive manipulation, export a real artifact, and pass independent verification before the feature is called delivered.

## Current implementation status

This document establishes the product and architecture contract only. At the time of writing, repository inspection found no holodeck scene runtime or physics engine integration. Rapier, MuJoCo, Project Chrono, and Jolt are evaluated candidates, not installed or admitted runtime capabilities. Implementation must proceed through the delivery sequence and must not claim physics support until code, tests, and first-run evidence exist.

## Technical references

- Rapier overview and features: https://www.rapier.rs/docs/
- Rapier JavaScript setup: https://www.rapier.rs/docs/user_guides/javascript/getting_started_js/
- Rapier determinism: https://www.rapier.rs/docs/user_guides/javascript/determinism/
- Three.js physics integration guidance: https://threejs.org/manual/pages/physics.html
- MuJoCo documentation: https://mujoco.readthedocs.io/en/latest/
- Project Chrono: https://projectchrono.org/
- Jolt architecture: https://github.com/jrouwe/JoltPhysics/blob/master/Docs/Architecture.md
