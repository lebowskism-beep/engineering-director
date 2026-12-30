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

## High-fidelity domain simulation requirements

The user's target is exceptionally high physical fidelity across environmental and mobility domains. A single general-purpose game-physics engine cannot satisfy this requirement. The Holodeck must orchestrate specialist numerical models, each with a defined domain of validity, authoritative inputs, measurable outputs, and validation suite.

### Weather, atmosphere, and coupled environmental systems

Weather must be modeled as a spatiotemporal numerical prediction problem, not as animated clouds, random rain particles, or a wind shader.

Evaluate and benchmark:
- **WRF (Weather Research and Forecasting):** regional atmospheric research and numerical weather prediction, including nested domains, configurable physical parameterizations, and data assimilation workflows.
- **NOAA UFS Weather Model:** a coupled Earth-system modeling framework and atmospheric model used in NOAA's operational numerical weather prediction ecosystem. Assess supported public releases, build requirements, input data, and compute feasibility.
- **WRF-Hydro and compatible hydrologic components:** watershed, soil moisture, streamflow, snowpack, groundwater, and inundation coupling where the use case requires it.
- **Ocean and wave models:** evaluate specialist ocean circulation and spectral wave models when marine weather, storm surge, coastal processes, or vessel operations require them.

Required physics include atmospheric dynamics, thermodynamics, moisture, cloud microphysics, radiation, turbulence and boundary-layer processes, surface exchange, precipitation, wind fields, and terrain/weather interactions at the selected scale. Model selection must consider grid spacing, time step, domain size, initial and boundary conditions, observation assimilation, forecast horizon, ensemble uncertainty, and verification against observations.

Do not describe a local high-resolution run as an accurate forecast merely because it uses a small grid. Resolution does not compensate for poor initialization, missing observations, unsuitable parameterizations, or inadequate validation. Weather is chaotic; expose forecast spread and uncertainty, and distinguish historical hindcasts, idealized experiments, nowcasts, and forecasts.

### Terrain, soil, ground, and geotechnical behavior

The ground model must distinguish visual terrain from physical subsurface and surface behavior. Required capabilities include:
- Terrain elevation, slope, roughness, land cover, drainage, and erosion inputs with source, resolution, date, and vertical datum.
- Soil and rock layers, density, porosity, moisture, saturation, permeability, cohesion, friction angle, compaction, and temperature where supported by sourced data.
- Contact mechanics, deformable terrain, sinkage, rutting, traction, granular flow, landslides, settlement, slope stability, and soil-water interaction as separate model capabilities.
- Groundwater, infiltration, runoff, river routing, floodplain inundation, snow and ice processes where relevant.
- Distinct collision meshes, render meshes, terrain grids, and geotechnical meshes with traceable transformations.

Use dedicated geotechnical, hydrology, granular, and multiphysics solvers selected for the requested question. Project Chrono modules may be evaluated for vehicle-terrain interaction and granular/contact use cases, but they do not automatically replace geotechnical finite-element or hydrologic models. Any constitutive soil model must state calibration data, parameter ranges, drainage assumptions, strain-rate assumptions, and scale limitations.

### Road vehicles and driving dynamics

A driving model must cover more than rigid-body collisions. Evaluate specialist vehicle dynamics such as Project Chrono Vehicle and other credible validated options for:
- Tire force and slip behavior, tire relaxation and combined slip where supported.
- Suspension kinematics/compliance, springs, dampers, anti-roll systems, steering, chassis, mass distribution, and inertia.
- Powertrain, transmission, differential, brakes, thermal limits, and energy consumption.
- Road profile, banking, grade, friction variation, wet/icy/gravel surfaces, and tire-road contact.
- Driver controls, stability systems, ABS/traction control, sensor models, and control-loop latency.
- Vehicle-to-vehicle and vehicle-to-environment interactions.

Validate against published reference maneuvers and measured datasets where licensing permits: steady-state cornering, step steer, sine-with-dwell, braking, acceleration, lane change, ride response, and tire characterization. Compare measurable outputs such as yaw rate, lateral acceleration, path error, wheel loads, slip angle, stopping distance, and energy use. State whether tires, road, driver, and control systems are empirical, reduced-order, or high-fidelity models.

### Flight and aircraft dynamics

Flight simulation requires a dedicated six-degree-of-freedom vehicle model and validated aerodynamic/control data. Evaluate JSBSim as an open flight dynamics model and compare its model interfaces and data assumptions with other specialist tools before admission.

Required capabilities:
- Six-degree-of-freedom rigid-body equations, mass properties, inertia, gravity model, and reference frames.
- Aerodynamic coefficient tables or validated aerodynamic models across angle of attack, sideslip, Mach, Reynolds number, control deflection, and configuration where data exists.
- Propulsion, engine response, fuel/mass depletion, atmosphere, wind, turbulence, icing and density-altitude effects as supported.
- Flight controls, actuators, sensors, navigation, autopilot, control laws, latency and failure injection for simulation.
- Ground handling, landing gear, runway conditions, crosswind, takeoff and landing behavior.
- Aircraft-specific validation datasets and clearly documented gaps.

Do not invent aerodynamic coefficients or imply aircraft-specific accuracy without traceable data. Generic aircraft templates are educational or exploratory until calibrated and independently checked. CFD-derived aerodynamic data must include mesh, turbulence model, boundary conditions, convergence, and comparison to experiment or trusted reference data.

### Marine and watercraft dynamics

Marine simulation should combine appropriate hydrodynamics and vessel dynamics rather than applying generic buoyancy alone. Evaluate specialist capabilities for:
- Hydrostatics, displacement, center of buoyancy, stability and righting moments.
- Six-degree-of-freedom vessel motion, added mass, damping, restoring forces and maneuvering.
- Waves, spectra, currents, wind, shallow-water effects and wave-structure interaction.
- Propeller, rudder, propulsion, cavitation approximations and resistance models as supported.
- Flooding, sloshing, mooring, station keeping and offshore structures where validated solvers exist.

Validate against model tests, published hull benchmarks, sea-keeping and maneuvering data. Identify scale effects and the limits of simplified wave and fluid coupling.

### Civil, structural, and infrastructure simulation

Provide distinct solver workflows for structural finite-element analysis, geotechnical engineering, hydrology/hydraulics, coastal processes, traffic and construction sequencing. Bridges, buildings, dams, roads, tunnels, retaining walls, foundations, drainage and utilities require domain-appropriate models, load cases, materials, boundary conditions, mesh quality checks, and code-specific review where applicable.

BIM/CAD visualization does not establish engineering suitability. Preserve units, coordinate systems, element identities, material provenance, load combinations, solver settings, mesh convergence, residuals, and review status. Safety-critical or regulated design conclusions require qualified professional review and must not be represented as certified by Axiom.

### Coupled simulation and shared environment state

The simulation coordinator must support explicit, versioned coupling contracts where two or more solvers exchange state. Examples include:
- Weather and terrain affecting vehicle traction, aircraft wind/turbulence, vessel wind/wave loading, and wildfire spread.
- Rainfall, soil saturation, terrain, drainage networks, rivers and flood inundation.
- Wind, waves, currents and vessel six-degree-of-freedom motion.
- Aerodynamic loads, structural deformation, thermal state and control response where the coupling method is validated.

Each coupling contract must define exchanged variables, units, coordinate frames, temporal synchronization, interpolation, conservation expectations, stability limits, and error propagation. A loose visual synchronization between simulations is not a physically coupled model.

### Domain validation matrix

For each supported domain, maintain a version-controlled validation matrix containing:
1. Claimed operating envelope and explicit exclusions.
2. Solver name, version, build, license and dependency provenance.
3. Governing equations, numerical method, constitutive/parameterization choices, and assumptions.
4. Input-data lineage, calibration sources, coordinate systems, units, and quality.
5. Analytic cases, canonical benchmarks, experimental or observational comparisons.
6. Mesh/grid and timestep convergence or sensitivity evidence.
7. Quantified error metrics, uncertainty bounds, and acceptance tolerances justified for that domain.
8. Repeatability, resource use, performance, and hardware profile.
9. Independent review and unresolved discrepancies.
10. Exact input/output digests and reproducible run manifest.

Validation must be task-specific. Passing a free-fall test does not validate a flight model; passing a vehicle handling benchmark does not validate tire behavior on deformable soil; matching a weather visualization does not validate a forecast. Keep experimental, exploratory, high-fidelity, and validated status labels separate.

### Axiom-assisted engineering workflow

Axiom should be used as an engineering collaborator to accelerate Holodeck development as soon as its actual available runtime and permissions support each task. The development workflow should:
- Ask Axiom to inspect the current repository and architecture before proposing work.
- Decompose the physics program into bounded, dependency-aware tasks with explicit acceptance tests.
- Delegate independent research, adapter scaffolding, schema design, test fixtures, documentation, benchmark harnesses, and code review to available specialist agents or workers.
- Give each task a branch/worktree, narrow file scope, declared tools, resource ceiling, and no production credentials.
- Require generated code to pass static checks, unit/integration tests, domain benchmark tests, security and license checks, and review by a separate agent or maintainer.
- Record agent identity, model/tool versions, prompt/task digest, source citations, changed files, commit, test logs, benchmark results, and reviewer disposition.
- Let Axiom critique and repair its own implementation within the existing bounded self-repair authorization when a defect is reported.
- Never treat an agent's own assertion as independent validation. Solver results need external reference cases or independently computed checks.
- Never give agents authority to purchase compute, invoke paid inference, expose secrets, deploy production, merge protected branches, or perform destructive/irreversible work without separate explicit approval.

Until the Axiom worker-to-orchestration bridge and general-purpose coding worker are proven end-to-end, use only the bounded tasks the current runtime demonstrably supports. Do not claim self-directed engineering execution based solely on task plans or queued jobs.

### Resource and accuracy trade-offs

High-fidelity weather, CFD, finite-element, geotechnical, and coupled multiphysics workloads can exceed a consumer laptop's memory, VRAM, storage, and compute capacity. The platform must estimate resource requirements before execution, offer a local feasibility report, and queue or decline infeasible work. It may use a lower-fidelity model only when the user accepts that profile and the output is clearly labeled. It must never silently substitute a cheaper approximation for a requested validated simulation.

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

## Photoreal worlds, assets, and simulation presentation

The Holodeck is a general-purpose world platform, not only a physics viewer. Its supported content domains should include:

- Natural environments: planetary surfaces, terrain, geology, vegetation, rivers, lakes, oceans, weather, atmosphere, and day/night cycles.
- Real-world places: geospatial maps, roads, buildings, city blocks, airports, ports, infrastructure, and captured environments where licensing and data quality permit.
- Built environments: architecture, interiors, civil infrastructure, industrial facilities, energy systems, and construction staging.
- Mobility: road vehicles, rail, aircraft, helicopters, watercraft, ships, submarines, spacecraft, and robotic systems.
- Creative worlds: original game levels, fictional locations, science-fiction settings, fantasy environments, and stylized or photoreal productions.

### Visual production pipeline

The rendering layer must be independent from the simulation backend. Unreal Engine 5 is the leading candidate for high-end native rendering and cinematic production; Three.js remains a candidate for browser-native lightweight scenes and web previews. Cesium is a candidate for geospatial globe, terrain, and streamed real-world context. These are architecture candidates, not current integrations or mandatory dependencies. Select the renderer per target device, distribution model, license, performance and asset pipeline.

The asset pipeline should support physically based materials, high-resolution textures, level-of-detail generation, instancing, virtualized geometry where available, physically plausible lighting, reflections, volumetric atmosphere, vegetation, water, particles, animation, spatial audio, and streaming. Asset sources may include procedural generation, licensed libraries, user imports, photogrammetry, LiDAR, and other reconstruction methods. Preserve source attribution, usage rights, scale, coordinate reference, capture date, and reconstruction quality.

Real-world data must not be silently presented as survey-grade geometry. Track separate quality dimensions for visual texture, geometric accuracy, semantic classification, collision suitability, interior completeness, and engineering provenance. A photogrammetric facade can look convincing while being unsuitable for structural analysis or precise collision.

### Reality and creation workflows

Provide two connected workflows:

- **Reality mode:** explore a real place or object using available map, imagery, terrain, BIM/CAD, scan, and other licensed source data. Show data coverage, age, resolution, coordinate reference, attribution, and known gaps.
- **Creation mode:** generate or edit environments, objects, vehicles, buildings, infrastructure, game assets, and fictional worlds. Keep generated geometry and metadata editable, versioned, and exportable.

A user must be able to move between visualization and engineering inspection without losing the relationship between render assets, scene entities, physical models, and source files. Use stable IDs and explicit links between visual meshes, collision meshes, CAD/BIM elements, and solver models.

### Visual and interaction acceptance

A scene is not accepted merely because it renders. The target experience must be convincing at the intended camera distance and supported hardware profile. Acceptance should include:

- Correct real-world scale, proportions, perspective, and spatial navigation.
- Coherent material response, lighting, shadows, reflections, exposure, and atmospheric depth.
- Plausible water, vegetation, weather, vehicle motion, animation, and contact effects for the declared fidelity profile.
- Consistent frame pacing, streaming behavior, and graceful level-of-detail transitions on declared target hardware.
- No obvious placeholder assets, broken materials, missing textures, clipping, z-fighting, or unexplained visual discontinuities in the primary journey.
- Representative close-up, mid-range, and wide shots with repeatable camera positions and captured evidence.
- Separate review of visual quality, interaction quality, physical behavior, and scientific validity. A pass in one category does not imply a pass in another.

Photorealism is a target quality, not a blanket claim. The system must expose where it uses generated, reconstructed, approximated, or measured content. It must not fabricate detail and label it as a faithful real-world reconstruction.

### Digital twin and civil engineering boundaries

Support import and visualization workflows for common geospatial, CAD, and BIM data formats through adapters. Preserve source coordinate systems, units, element identifiers, and metadata. Provide conversion and validation reports rather than silently dropping unsupported attributes.

Civil and structural analysis must use dedicated, validated engineering solvers and appropriately prepared geometry, materials, loads, constraints, and boundary conditions. A visually detailed building model is not automatically an analysis-ready finite-element model. Road, bridge, dam, building, flood, coastal, and utility analyses each require domain-specific assumptions and validation. Results must be marked exploratory unless the solver, model, and validation protocol meet the selected profile.

## Current implementation status

The first renderer-independent scene-document foundation is now implemented in `src/holodeck/scene-document.ts`, with contract tests in `src/holodeck/scene-document.test.ts`. It validates versioned SI scene documents, stable entity IDs and parent references, transforms, normalized rotations, positive scales, PBR material ranges, bounded primitive and asset references, explicit rigid-body mass/collider metadata, and rejects unknown fields such as executable scripts.

This is a validated data contract only. It does not yet persist scenes, render geometry, load assets, implement undo/redo, synchronize a physics world, or execute simulations. Rapier, MuJoCo, Project Chrono, and Jolt remain evaluated candidates, not installed or admitted runtime capabilities. The next implementation stage is a persistent scene repository and renderer-backed read-only scene viewer, followed by transactional edits and undo/redo. Physics integration remains gated on adapter tests and numerical benchmarks. Do not claim a Holodeck runtime or physics support until the complete code, tests, and first-run evidence exist.

## Technical references

- Rapier overview and features: https://www.rapier.rs/docs/
- Rapier JavaScript setup: https://www.rapier.rs/docs/user_guides/javascript/getting_started_js/
- Rapier determinism: https://www.rapier.rs/docs/user_guides/javascript/determinism/
- Three.js physics integration guidance: https://threejs.org/manual/pages/physics.html
- MuJoCo documentation: https://mujoco.readthedocs.io/en/latest/
- Project Chrono: https://projectchrono.org/
- Jolt architecture: https://github.com/jrouwe/JoltPhysics/blob/master/Docs/Architecture.md

## University Museum experiment integration

The 3D Sandbox University Museum is a separate educational destination within the Holodeck, specified in `HOLODECK-3D-SANDBOX-UNIVERSITY-MUSEUM.md`. It consumes the same admitted simulation adapters and provenance records but owns a separate educational UI shell. Educational overlays, teaching labels, historical annotations, exhibit navigation, and learning progress must never appear in the regular Holodeck Simulator.

Every admitted simulation capability must declare at least one corresponding reproducible Museum experiment. Experiment manifests must identify the solver adapter, variables, units, initial/boundary conditions, data sources, model assumptions, validation cases, uncertainty, and immutable run provenance. The Museum must not present interactive graphics as scientific computation or treat a visually plausible scene as validation.

The Experiment Orchestrator selects tools and specialist agents using declared capabilities, benchmark evidence, source rights, compatibility, resource estimates, and the existing $0-only policy. It composes a 3D exhibit from the scene graph, runs the appropriate domain solver in a bounded worker, compares results with analytical or authoritative reference cases, and produces a reproducible, source-grounded explanation. Unsupported or unvalidated domains remain explicitly labeled conceptual or unavailable.

## Visual asset realism and measured geometry

Holodeck scenes and Museum exhibits should be real or convincingly realistic by default. Prefer rights-cleared photogrammetry, LiDAR, structured-light scans, CT-derived geometry where appropriate, authoritative terrain/geospatial data, CAD/BIM, and measured reference geometry. Photogrammetry is an encouraged acquisition path, not a guarantee of dimensional or engineering accuracy.

Track asset class and provenance: measured/scanned, CAD/BIM, scientifically reconstructed, procedurally generated, or artistic. Preserve scale, coordinate system, capture date, calibration, source rights, processing history, mesh/texture quality, and uncertainty. Maintain separate render, collision, and solver geometry when their requirements differ. Never infer physical accuracy from visual realism. Visual assets and simulation models must each pass their own domain-specific validation.
