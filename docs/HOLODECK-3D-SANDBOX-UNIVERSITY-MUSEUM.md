# Axiom Holodeck: 3D Sandbox University Museum

**Status:** Product and engineering contract. This document defines the required experience and admission criteria. It does not claim the museum, exhibit catalog, data integrations, or solver integrations are already implemented.

## 1. Product boundary

The **3D Sandbox University Museum** is a dedicated destination inside Axiom's Holodeck. It is an interactive science museum, experimental university, and learning laboratory built from realistic, manipulable 3D exhibits.

It is a distinct product section, not an educational skin placed over the regular Holodeck.

- **Holodeck Simulator:** professional scene creation, exploration, engineering, simulation, visualization, and deliverable production. No museum labels, educational hover cards, exhibit narration, lesson progress UI, or museum-specific overlays appear here by default.
- **University Museum:** curated galleries, exhibits, experiment stations, transparent educational information overlays, guided investigations, historical context, source records, learning pathways, and assessment tools.
- Both destinations may use the same underlying scene graph, asset pipeline, renderer, physics adapters, simulation coordinator, AI tools, and provenance services. They must use separate UI shells, route/state namespaces, and presentation policies.
- A scene or experiment may be opened from the Museum into the regular Holodeck as a clean simulation workspace. Educational UI is removed during that handoff; the experiment's model, parameters, units, provenance, and initial conditions remain attached.
- Returning to the Museum restores the exhibit context without contaminating the regular simulator.

## 2. Experience goals

The Museum should feel like a world-class national science museum crossed with a hands-on research university and an interactive 3D laboratory.

Visitors should be able to:
- Walk, fly, teleport, or navigate through architecturally rich galleries and full-scale exhibits.
- Inspect complete 3D models, cutaways, exploded assemblies, cross-sections, transparent materials, field lines, particle tracks, wavefronts, flow fields, and internal mechanisms.
- Grab, rotate, assemble, disassemble, measure, weigh, tune, launch, drive, fly, heat, cool, illuminate, electrify, perturb, and otherwise manipulate exhibits where physically meaningful.
- Change one or many controlled variables, run experiments, pause, step, rewind, reset, compare runs, save hypotheses, and export results.
- Observe both immediate visual consequences and measured numerical outputs: forces, vectors, temperatures, pressure, energy, momentum, fields, stress, strain, flow, uncertainty, solver residuals, and relevant domain quantities.
- Move between intuitive explanations and deeper technical detail without being forced into a lecture.
- Learn from real historical experiments, original observations, authoritative measurements, archival documents, scientific papers, and clearly labeled reconstructions.
- Create a new experiment from a supported scientific question, while being told when evidence or a validated model is insufficient.

The experience must be enjoyable and approachable without simplifying facts into falsehoods. Wonder is the invitation; evidence is the foundation.

## 3. Museum visual and interaction system

### 3.1 Gallery environment
- High-quality, realistic 3D architecture, exhibit lighting, materials, acoustic treatment, signage, accessibility routes, and believable scale.
- Distinct galleries organized by scientific domain, with clear spatial navigation and optional guided routes.
- A central orientation atrium, gallery directory, search, featured exhibit area, saved experiments, and research library.
- Exhibit stations must be usable at desktop and supported mobile sizes. VR is an optional future capability, not a dependency for core operation.
- Support keyboard, mouse, touch, controller, and accessible alternatives where supported by the host application.

### 3.2 Educational information overlay
The Museum alone owns the educational overlay system.

- Use a translucent, glass-like, futuristic visual language: subtle blur/transparency, fine luminous edges, restrained accent lighting, legible typography, and careful contrast.
- Hover/focus reveals contextual cards, labels, measurement callouts, definitions, source notes, and interaction affordances. Click/tap pins a card; escape/outside click closes it. Hover must never be the only way to access information.
- Use spatial leader lines and anchored labels that track the referenced object without obscuring the experiment.
- Layer information progressively: **Quick insight**, **How it works**, **Explore the mathematics**, **Historical record**, **Sources and data**, and **Model limitations**.
- Support glossary terms, unit conversion, equation notation, accessible text descriptions, captions, screen-reader semantics, and high-contrast mode.
- Avoid constant popups, clutter, and giant opaque panels. The 3D exhibit remains the visual focus.
- Cards must disclose whether displayed information is measured, historical, derived, simulated, reconstructed, or illustrative.
- Every factual card must link to its source record. Every numerical simulation result must link to its run record and model configuration.
- Respect reduced-motion preferences and provide controls to reduce visual effects.

### 3.3 No museum UI leakage
The standard Holodeck Simulator must not render Museum overlays, hover cards, exhibit titles, teaching hints, historical annotations, quizzes, lesson progress, or gallery navigation. Enforce this with separate route/layout roots and automated UI tests, not merely a CSS convention.

## 4. Exhibit and experiment architecture

A **gallery** contains exhibits. An **exhibit** contains one or more experiment stations. An **experiment** is a reproducible scientific investigation with:
- A learning question and falsifiable hypothesis prompt.
- A realistic, inspectable 3D model with stable entity IDs.
- A controlled set of inputs, independent/dependent variables, constants, and valid ranges.
- A declared physical or computational model and a solver adapter.
- Initial and boundary conditions, units, coordinate frame, resolution, timestep, and random seed where applicable.
- An interactive procedure and one-click reset.
- Live visualizations and numerical measurements.
- Expected qualitative behavior and, when available, reference values or analytical solutions.
- A result interpretation guide that does not reveal answers before the user experiments.
- A provenance record for facts, datasets, models, and assets.
- Uncertainty, domain-of-validity, approximation, and limitation disclosures.
- A saved run with immutable input/output digests and a reproducible replay configuration.

Every supported simulation capability in Axiom should have at least one corresponding Museum experiment. The experiment catalog is generated from the capability registry and coverage matrix. A newly admitted simulation backend must declare its educational experiment coverage before it is considered fully integrated. If an area is unsupported or lacks validated data, show a clearly labeled conceptual/illustrative station or an honest "not yet available" entry; never fake a scientific simulation.

## 5. Scientific coverage: galleries and starter exhibit portfolio

This is a coverage baseline, not a limit. The catalog must grow as new capabilities, solvers, datasets, and research sources are admitted.

### A. Classical mechanics and motion
- Newton's laws force laboratory: force vectors, mass, acceleration, friction, inclined planes, pulleys, and free-body diagrams.
- Projectile motion: launch angle, initial speed, drag, wind, gravity, trajectories, and range.
- Pendulum and coupled pendulums: period, length, amplitude, damping, resonance, and energy transfer.
- Rotational dynamics: torque, angular momentum, gyroscopes, precession, and moment of inertia.
- Collisions: elastic/inelastic impacts, momentum conservation, restitution, and center-of-mass frames.
- Oscillators and resonance: springs, damping, driven response, phase, and frequency response.
- Gravitation: inverse-square law, orbital paths, escape velocity, and multi-body perturbations.
- Relativity demonstrations: spacetime diagrams, time dilation, length contraction, and gravitational lensing, clearly distinguishing explanatory visualizations from numerical relativity.

### B. Fluids, gases, thermodynamics, and weather
- Pressure, buoyancy, Archimedes' principle, hydrostatics, and communicating vessels.
- Bernoulli and flow demonstrations with clear assumptions and limits.
- Laminar/turbulent transition, boundary layers, wakes, vortices, drag, and lift.
- Heat transfer: conduction, convection, radiation, phase change, and thermal equilibrium.
- Engines and thermodynamic cycles: Carnot, Otto, Diesel, Rankine, refrigeration, and heat pumps.
- Weather systems: pressure gradients, fronts, convection, cloud microphysics concepts, precipitation, wind fields, and severe-weather dynamics.
- Climate system: energy balance, greenhouse effect, ocean-atmosphere coupling, and paleoclimate evidence. Distinguish weather prediction from climate projection.
- Hydrology: infiltration, runoff, watersheds, river flow, groundwater, flooding, and sediment transport.

### C. Electromagnetism, circuits, optics, and waves
- Electrostatics, charge distributions, Coulomb's law, electric potential, and field mapping.
- DC/AC circuit benches with resistors, capacitors, inductors, transformers, motors, and generators.
- Electromagnetic induction, eddy currents, magnetic fields, and Maxwell-equation field visualizations.
- Geometric optics: reflection, refraction, lenses, mirrors, cameras, telescopes, and microscopes.
- Interference, diffraction, polarization, standing waves, acoustics, resonance, and Doppler effect.
- Antennas, radio propagation, spectrum, and signal modulation.
- Semiconductor junctions, transistors, logic gates, and simple integrated circuit models.

### D. Quantum, atomic, nuclear, and particle physics
- Historical atomic models and scattering experiments, clearly labeled as historical reconstructions.
- Quantized energy levels, spectra, photoelectric effect, and wave-particle experiments.
- Double-slit experiment with single-particle accumulation and measurement choices; avoid implying classical hidden trajectories.
- Quantum tunneling, spin, uncertainty, entanglement, and quantum circuits using mathematically explicit models.
- Radioactive decay, half-life, shielding, detector interactions, and nuclear binding energy.
- Particle detector event displays, conservation laws, particle families, and accelerator concepts using sourced public event data where available.
- Fusion, fission, stellar nucleosynthesis, and radiation interactions with safety context.

### E. Earth, geology, oceans, and environment
- Interactive Earth layers, plate tectonics, mantle convection, earthquakes, seismic waves, and fault mechanics.
- Rock cycle, mineral structures, crystallography, erosion, weathering, and sedimentation.
- Volcano structure, magma dynamics concepts, and eruption hazard scenarios.
- Terrain formation, slope stability, landslides, soil mechanics, groundwater, and geotechnical foundations.
- Ocean circulation, tides, waves, coastal erosion, salinity, density stratification, and marine ecosystems.
- Watersheds, river meanders, floodplains, wetlands, glaciers, ice sheets, and sea-level change.
- Ecosystems, food webs, biodiversity, carbon cycles, and environmental system dynamics.

### F. Biology, anatomy, and life sciences
- Anatomical systems with layered, labeled, inspectable 3D models and sourced anatomical references.
- Cell structures, membranes, transport, mitosis, and cellular energetics.
- DNA structure, replication, transcription, translation, inheritance, and population genetics.
- Evolution, natural selection, phylogenetic trees, and population dynamics.
- Physiology: circulation, respiration, nervous systems, biomechanics, and homeostasis.
- Microbiology, immune-system concepts, epidemiology, and ecological interactions.
- Molecular structures, proteins, enzymes, and biochemical pathways.
- Distinguish educational models from clinical tools; no diagnostic claims.

### G. Chemistry and materials science
- Atomic orbitals, bonding, molecular geometry, polarity, intermolecular forces, and molecular dynamics.
- Interactive periodic table tied to sourced element properties.
- Reaction kinetics, equilibrium, catalysts, thermochemistry, electrochemistry, and pH.
- Molecular assembly, stereochemistry, polymers, crystal lattices, and material phases.
- Phase diagrams, diffusion, heat treatment, stress-strain, fracture, fatigue, and corrosion.
- Spectroscopy and analytical instrument simulations with real reference spectra.
- Safety labels and simulated-only handling for hazardous processes; no instructions for unsafe real-world synthesis.

### H. Astronomy, astrophysics, and space
- Scale of the solar system, orbital mechanics, eclipses, seasons, tides, and planetary systems.
- Telescope optics, spectroscopy, stellar evolution, fusion, supernovae, neutron stars, and black holes.
- Galaxy formation, gravitational lensing, cosmic expansion, dark matter/evidence, and cosmic microwave background.
- Spacecraft trajectories, launch windows, staging concepts, re-entry heating, orbital rendezvous, and attitude control.
- Satellite communications, remote sensing, planetary geology, and mission reconstruction.
- Use authoritative ephemerides and mission datasets; label artistic reconstructions.

### I. Engineering and applied science
- Structural mechanics: trusses, beams, bridges, buckling, vibration, fatigue, and failure analysis.
- Civil systems: buildings, foundations, dams, tunnels, roads, drainage, and earthquake response.
- Mechanical systems: gears, bearings, linkages, turbines, pumps, engines, and manufacturing processes.
- Electrical power grids, generators, transformers, storage, renewable systems, and load flow.
- Robotics: manipulators, sensors, actuators, kinematics, dynamics, feedback, and control.
- Vehicle dynamics: tire models, suspension, braking, traction, rollover, and crash-energy concepts.
- Flight: lift/drag, stability, control surfaces, propulsion, performance envelopes, and flight dynamics.
- Marine systems: buoyancy, propulsion, maneuvering, waves, stability, and seakeeping.
- Industrial processes: heat exchangers, fluid networks, process control, materials handling, and reliability.
- Computing: logic, architecture, networks, algorithms, cryptography concepts, and physical computing.

### J. Mathematics, computation, and information
- Geometry, vectors, transformations, coordinate systems, and 3D projection.
- Calculus, differential equations, numerical integration, and stability.
- Probability, statistics, distributions, Bayesian inference, and uncertainty.
- Linear algebra, eigenvalues, optimization, and dimensional analysis.
- Cellular automata, agent-based models, discrete systems, chaos, and fractals.
- Algorithms, complexity, sorting, graph traversal, pathfinding, and network flow.
- Information theory, coding, compression, error correction, and cryptographic primitives.

### K. History of science and landmark experiments
Reconstruct historic apparatus and procedures only from credible records, with dates, researchers, locations, instruments, original observations, and source citations. Candidate exhibits include:
- Galileo's inclined-plane and pendulum investigations.
- Newton's prism experiments and classical mechanics.
- Cavendish torsion balance and measurement of gravitational attraction.
- Young's double-slit work and later quantum experiments, explicitly distinguishing historical apparatus from modern interpretations.
- Ørsted's electromagnetic observation; Faraday's induction experiments.
- Joule's mechanical equivalent of heat.
- Michelson-Morley interferometry and the historical development of relativity.
- Rutherford's scattering experiment and development of atomic models.
- Millikan's oil-drop experiment, with historical apparatus and uncertainty context.
- Hertz's electromagnetic wave experiments.
- Foucault's pendulum and gyroscope demonstrations.
- Hubble-era astronomical observations and modern distance-ladder context.
- LIGO gravitational-wave detection, using public collaboration material and event data.
- Apollo navigation, lunar science, and mission telemetry reconstructions.
- Plate tectonics evidence from seafloor spreading, paleomagnetism, and seismic observations.
- DNA structure discovery with accurate attribution, original evidence context, and responsible historical framing.

Historical exhibits must not erase contributors, misattribute discoveries, or present contested interpretations as settled fact. Explain how scientific understanding changed over time.

## 6. Real-world factual data and academic knowledge

### 6.1 Source hierarchy
Use authoritative, traceable sources, prioritizing:
1. Original papers, laboratory notebooks, archival records, and primary historical documents.
2. Peer-reviewed journals, university repositories, scholarly books, and academic corpora with documented rights.
3. Government and intergovernmental scientific agencies, standards bodies, observatories, national laboratories, and public research institutions.
4. Curated educational collections and reputable museums for explanatory material, with original sources linked where possible.

Potential source ecosystems include NASA, NOAA, USGS, NIST, NCBI, NIH, NSF, DOE national laboratories, CERN, ESA, JPL, US National Archives, university libraries, arXiv (clearly marked as preprint), Crossref, OpenAlex, PubMed, Europe PMC, and institutional repositories. This is a candidate source list, not a claim that Axiom has connected to or licensed every corpus.

### 6.2 Knowledge and corpus ingestion
- Build a provenance-aware academic knowledge index with source URL/identifier, authors, title, publication date, version, institution, DOI/PMID/arXiv ID where available, license/terms, access date, and content hash.
- Ingest metadata first; fetch full text or datasets only when access and reuse rights permit.
- Respect copyright, database terms, robots/access rules, attribution, privacy, and license restrictions. Do not scrape restricted corpora or silently train on copyrighted content.
- Preserve source passages and dataset records with stable references so generated explanations can be audited.
- Separate peer-reviewed publication, preprint, official dataset, textbook synthesis, historical source, and popular explanation.
- Track retractions, corrections, errata, version changes, and contradictory evidence.
- Use retrieval and source-grounded synthesis; never invent a citation or imply a source supports a claim it does not.
- For numeric constants, use authoritative references such as NIST CODATA where applicable, recording edition/version and uncertainty.
- For geospatial and Earth data, record CRS/datum, units, spatial/temporal resolution, collection method, calibration, and known quality limits.
- For historical facts, preserve exact dates and attribution only when supported by sources.

### 6.3 Fact and model provenance
Every exhibit maintains separate provenance for:
- Historical narrative and quotations.
- Scientific facts and constants.
- Measured/reference datasets.
- 3D geometry and textures.
- Simulation equations and model assumptions.
- Solver implementation and version.
- Validation cases and measured error.
- Generated educational text and its supporting evidence.

A beautiful model does not validate its physics. A peer-reviewed paper does not automatically validate an implementation. A public dataset does not automatically grant unrestricted reuse.

## 7. Engine and tool orchestration

Do not select one monolithic engine and pretend it knows every scientific discipline. Build an **Experiment Orchestrator** over the existing Holodeck scene graph, tool registry, simulation coordinator, specialist agents, and provenance system.

The orchestrator must:
1. Parse a learning question into a domain, system boundary, variables, desired outputs, and educational objective.
2. Retrieve evidence from authorized academic corpora and authoritative datasets.
3. Construct a sourced experiment specification and identify missing parameters.
4. Match the experiment to an admitted solver/tool using declared capabilities, units, fidelity, license, cost, platform, and validation coverage.
5. Assemble or retrieve the 3D exhibit model and link visual, collision, CAD/BIM, and solver representations by stable entity IDs.
6. Generate controls, instrumentation, plots, labels, and explanatory layers from the experiment schema.
7. Run the simulation in a bounded isolated worker; stream progress and safe preview data.
8. Compare outputs with analytic solutions, authoritative reference cases, or sourced measurements where available.
9. Produce an evidence-backed interpretation, uncertainty report, and reproducible run record.
10. Save the experiment, allow replay/forking, and export a clean scene or model into the ordinary Holodeck.

### Engine responsibilities
- **Rendering and interaction:** use the admitted high-quality 3D renderer and scene graph. Unreal Engine 5 and browser-native Three.js remain candidates to evaluate for their different delivery targets; neither is assumed integrated solely by this document.
- **Real-world spatial context:** evaluate Cesium and licensed/open geospatial sources for globe, terrain, imagery, and 3D Tiles workflows where relevant.
- **Asset authoring:** evaluate Blender and compatible interchange formats for procedural and hand-authored geometry, materials, animation, and asset validation.
- **Interactive physics:** use the admitted real-time physics adapter for responsive exhibit interactions, never as a substitute for specialist science solvers.
- **Specialist computation:** select the appropriate validated domain solver (for example weather, CFD, FEM, molecular, orbital, multibody, circuit, or biological models) through typed adapters.
- **AI coordination:** specialist agents may research, build geometry, write adapters, generate experiment schemas, create tests, and review evidence. Each task has narrow scope, reproducible inputs, and reviewable outputs.
- **Data and knowledge:** use retrieval-backed academic corpora and authorized data connectors with citations and license checks.

Axiom must select tools based on evidence and task requirements, not brand preference. Candidate engines and solvers require benchmark, license, security, compatibility, resource, and $0-cost evaluation before admission.

## 8. Learning interaction and experiment controls

Each station should support, as appropriate:
- Play/pause, reset, single-step, slow motion, timeline scrub, and repeat.
- Variable sliders, numeric inputs with units, presets, and safe min/max bounds.
- Drag-and-drop components, object placement, assembly, and manipulation.
- Measurement tools: ruler, calipers, protractor, stopwatch, force probe, thermometer, pressure probe, voltmeter, ammeter, oscilloscope, spectrum analyzer, and domain-specific instruments.
- Live charts, vector arrows, field visualizations, cross-sections, particle traces, and data tables.
- Compare two or more saved runs, overlay graphs, difference views, and controlled A/B experiments.
- Hypothesis notes, prediction prompts, observation journal, and optional quizzes.
- Beginner, intermediate, advanced, and research views. Advanced controls should be discoverable without overwhelming first-time visitors.
- Save, duplicate, fork, share within authorized workspace scope, and export results.
- Guided tours and open exploration. Do not force gamification, leaderboards, or quizzes.

Experiments should encourage changing one variable at a time when that is scientifically appropriate, while also supporting factorial, sensitivity, stochastic, and multi-variable studies where appropriate.

## 9. Scientific correctness, uncertainty, and safety

- Never claim absolute or universal accuracy. Report the model's domain of validity, assumptions, uncertainty, resolution, numerical error, and validation evidence.
- Separate measured data, analytic reference values, simulated outputs, inferred quantities, and illustrative values visually and semantically.
- Display units and significant figures appropriate to the source and instrument.
- Where a solver has no validated coverage for the requested experiment, downgrade the fidelity label and explain why.
- Preserve raw data and derived data separately.
- Show numerical instability, divergence, non-convergence, invalid inputs, and out-of-domain behavior rather than smoothing them away.
- Use scientifically appropriate random seeds and expose stochastic variability.
- Protect users from unsafe real-world replication: hazardous chemistry, radiation, high voltage, high pressure, dangerous machinery, pathogens, weapons, and other high-risk experiments are simulated-only, with safety framing and no dangerous operational instructions.
- Provide age-appropriate presentation settings without altering the underlying scientific facts.
- Include accessibility, privacy, and content moderation for shared experiments.

## 10. Performance and hardware strategy

Target the user's RTX 4070 8GB VRAM, Intel i9-14900HX, and 32GB RAM as a useful local baseline, not a universal minimum.

- Use level of detail, instancing, texture streaming, mesh compression, occlusion culling, and scene partitioning.
- Keep rendering, physics, UI, and high-fidelity solvers decoupled.
- Run expensive solvers asynchronously with progress, cancellation, checkpoints, and bounded CPU/GPU/memory budgets.
- Cache immutable assets and reproducible results by content digest.
- Offer lightweight interactive previews locally and explicitly distinguish them from high-fidelity runs.
- No surprise cloud compute, paid inference, metered APIs, or hosted solvers. Any future cloud execution requires explicit user authorization and must pass the existing $0 policy unless the user deliberately changes it.
- Degrade visual fidelity gracefully under resource pressure without silently degrading scientific solver fidelity. If a solver must change, require disclosure and a new run record.

## 11. Museum content and quality operations

Maintain a catalog manifest for every gallery, exhibit, and experiment, including:
- Stable IDs, titles, domain taxonomy, age/accessibility metadata, prerequisite concepts, learning objectives.
- Required assets, interaction controls, simulation adapters, datasets, and knowledge references.
- Fidelity profile, validation suite, uncertainty statement, known limitations, and safety classification.
- Source licenses, attribution text, asset rights, and content revision history.
- Supported device profiles, performance budget, visual review status, scientific review status, and release state.

Use specialist review roles for physics, mathematics, engineering, history of science, pedagogy, accessibility, graphics, and security. An AI-generated exhibit is a draft until its sources, equations, data, interactions, and results pass automated and human-review gates appropriate to the claim.

## 12. Acceptance gates

The Museum is not complete when a gallery renders or a demo runs. A release candidate must pass:

1. **Separation:** Museum overlays and navigation appear only inside the University Museum. The regular Holodeck has no educational overlay leakage.
2. **3D quality:** representative close, medium, and wide views show coherent geometry, materials, lighting, scale, and interaction with no critical rendering defects.
3. **Experiment integrity:** each experiment has explicit variables, units, initial/boundary conditions, reset, repeat, and reproducible run records.
4. **Scientific validation:** analytic and authoritative reference cases pass domain-specific tolerances; uncertainty and limitations are displayed.
5. **Source traceability:** every factual claim and external dataset has an auditable source and rights record.
6. **Interaction:** mouse, keyboard, touch, focus, accessibility, and reduced-motion paths work for the supported target devices.
7. **Performance:** frame time, memory, solver latency, cancellation, and resource ceilings are measured on declared hardware.
8. **Failure behavior:** missing data, invalid parameters, solver divergence, unavailable backends, and revoked sources produce clear states, never fabricated results.
9. **First-run acceptance:** a new user can open the Museum, choose an exhibit, run and manipulate an experiment, understand the measurements, save/replay the run, and return to the clean Holodeck without setup surprises.
10. **Provenance:** acceptance evidence is tied to exact commits, assets, datasets, model versions, solver versions, configurations, and output digests.

## 13. Delivery sequence

1. Define separate Museum route/layout and enforce no-overlay leakage with E2E tests.
2. Build a polished 3D Museum atrium and gallery navigation with one fully realized exhibit.
3. Deliver a reusable experiment schema, station controls, measurement tools, run history, and provenance records.
4. Build a curated starter portfolio across mechanics, electromagnetism, optics, fluids, thermodynamics, Earth science, biology, chemistry, astronomy, and engineering.
5. Add historical apparatus reconstructions with archival/primary-source provenance.
6. Integrate academic metadata and authorized datasets with citation and rights tracking.
7. Connect admitted specialist solvers through the Experiment Orchestrator and validate each domain separately.
8. Expand coverage automatically as new simulation capabilities are admitted, requiring at least one experiment per supported capability.
9. Run first-run acceptance on the declared hardware and supported browser/device matrix.

## 14. Non-negotiable product principle

The Museum is a fraction of the Holodeck, not its replacement. It should make the universe understandable by letting people interact with scientifically grounded models. It must be beautiful, playful, deep, historically honest, reproducible, and rigorous. When the science is uncertain, the experience teaches the uncertainty rather than hiding it.
