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

## 15. All-ages public learning and accessibility

The Museum is a public learning environment for everyone: children, families, curious adults, school groups, educators, university students, researchers, and visitors with different languages, abilities, learning preferences, and levels of prior knowledge. It must be welcoming to a first-time five-year-old and still intellectually useful to a graduate researcher. Do not treat this as a children-only product or an expert-only laboratory.

### 15.1 Progressive learning, one truthful science

Every exhibit supports progressive layers without fragmenting the underlying scientific truth:

- **Play:** immediate, safe, intuitive interaction with a clear invitation. Visitors can explore before reading.
- **Discover:** short, plain-language explanations of what happened and what to notice.
- **Understand:** causal explanations, vocabulary, diagrams, and guided experiments.
- **Investigate:** controlled variables, measurement instruments, graphs, units, repeatable runs, and hypothesis testing.
- **Study deeply:** equations, derivations, model assumptions, uncertainty, source documents, datasets, solver configuration, and research references.

Visitors can move freely between layers. No knowledge level is a locked gate. Advanced controls can be revealed progressively, while an educator or visitor can open the full controls immediately. Keep the science consistent: simplify wording and interaction, never falsify the model or conceal a material limitation.

### 15.2 Age-aware pathways, not age-based restrictions

Offer optional pathways such as Family Explorer, Young Scientist, School Visit, Independent Learner, University Study, Educator/Lab, and Researcher. These are adjustable presentation and guidance presets, not assumptions about a visitor's ability. Let visitors choose their pace, reading depth, narration, challenge level, and amount of guidance. A child may be ready for advanced mathematics; an adult may be encountering the concept for the first time.

For younger visitors, use short sentences, concrete examples, large touch targets, visual cause-and-effect, friendly narration, and safe resettable interactions. Avoid baby talk, patronizing language, frightening presentation, manipulative rewards, and unnecessary reading barriers. For advanced visitors, expose full parameter ranges, mathematical detail, raw measurements, downloadable data, and references.

### 15.3 Learning by doing

Every experiment should offer a welcoming first action and a meaningful discovery loop:

1. Invite the visitor with a question, puzzle, challenge, or surprising observation.
2. Let them predict what might happen, with no penalty for being wrong.
3. Let them manipulate the exhibit and observe the result.
4. Show measurements and help them compare prediction with observation.
5. Explain why the result occurred and what the model does not include.
6. Invite another experiment that changes one variable or tests a new hypothesis.
7. Offer an optional real-world connection, historical story, or deeper investigation.

Provide guided tours and open exploration. Support hints that reveal progressively rather than immediately giving away an answer. Allow reset, replay, compare, save, and share within the visitor's authorized workspace. Do not use public leaderboards or competitive scoring as the default measure of learning.

### 15.4 Accessibility and inclusive interaction

Accessibility is a core acceptance requirement, not a later polish task. Support keyboard-only navigation, mouse, touch, controller where available, screen readers for interface content, captions and transcripts, adjustable text size, strong contrast, color-independent data encoding, reduced motion, and non-hover alternatives. Essential information must never exist only in a hover effect, sound cue, color, or 3D spatial position. Provide 2D diagrams, text descriptions, and accessible controls when a 3D interaction is difficult or unavailable.

Offer adjustable narration speed, optional audio description, plain-language glossary definitions, multilingual-ready content, and units that can be switched without changing the underlying SI canonical values. Respect reduced-motion settings and avoid flashing or disorienting effects. Make the experience usable on supported desktop, tablet, and mobile devices without requiring VR.

### 15.5 Family, classroom, and educator experiences

Support a shared family or classroom session in which participants can observe the same experiment, take turns controlling it, compare predictions, and discuss results. Provide educator-created lesson sequences, age/grade-band suggestions as optional guidance, learning objectives, preparation notes, discussion prompts, and exportable experiment records. Educator tools must not expose one learner's private data to another without authorization. School/group modes require appropriate privacy controls and must not depend on collecting unnecessary personal information from children.

### 15.6 Natural history as a first-class museum domain

The Museum is both a science museum and a natural history museum. Include immersive, evidence-grounded galleries for paleontology, fossils, prehistoric life, evolution, biodiversity, ecology, botany, zoology, marine life, human origins, Earth history, minerals, rocks, meteorites, and the history of life. Visitors should inspect accurate 3D specimens, anatomical structures, geological strata, habitats, food webs, geological timelines, and reconstructed ancient environments.

Distinguish original specimens, scans, casts, reconstructions, artistic restorations, and hypothetical interpretations. Cite collection institutions, specimen identifiers, discoverers where documented, locality and geological context where publishable, age-dating method and uncertainty, taxonomy/version, and image/scan rights. Do not invent missing provenance or present disputed reconstructions as settled fact. Respect cultural heritage, Indigenous knowledge and sovereignty, repatriation concerns, and restrictions on sensitive archaeological or fossil locality data.

### 15.7 Child safety and respectful learning

Use age-appropriate presentation settings without making unsupported claims about a visitor's age. Do not expose children to public contact, unsolicited external messaging, targeted advertising, manipulative engagement loops, or unnecessary data collection. Any account, group, sharing, or communication feature must follow the platform's applicable privacy, consent, and safeguarding requirements. Experiments involving hazards must be clearly simulated, with no unsafe real-world procedural instructions.

### 15.8 Acceptance gates for an all-ages exhibit

An exhibit is not accepted until reviewers can verify:
- A first-time visitor can begin and achieve a meaningful interaction without prior subject knowledge.
- A child-friendly explanation is understandable without being scientifically false.
- An adult beginner can progress to a sound conceptual explanation.
- An advanced learner can inspect the model, variables, measurements, assumptions, uncertainty, and sources.
- The same experiment produces consistent underlying results across presentation levels.
- Keyboard, touch, screen-reader-relevant labels, contrast, text scaling, captions/transcripts where applicable, and reduced-motion behavior are tested.
- The visitor can reset and reproduce the experiment, and its data/provenance are retained correctly.
- The Museum's educational UI remains isolated from the regular Holodeck Simulator.

## 16. Real-world appearance and photogrammetry-first asset policy

The visual standard across the Museum is **real, or convincingly realistic**. The default presentation must not look like a toy, low-detail game prototype, cartoon, generic low-poly scene, or abstract placeholder. Stylization is permitted only as an explicitly selected teaching mode when it improves comprehension, and it must never be confused with the real specimen, historical record, or scientific result.

- Prefer genuine, rights-cleared photogrammetry, structured-light scans, LiDAR, CT/MRI-derived geometry where appropriate and authorized, museum specimen scans, and authoritative geospatial/terrain datasets when they are fit for the intended purpose.
- Photogrammetry is an encouraged first-class acquisition method for specimens, fossils, rocks, artifacts, buildings, landscapes, machinery, and environmental settings. Preserve source imagery/scan provenance, capture conditions, scale calibration, coordinate reference, processing history, mesh quality, texture resolution, and known reconstruction gaps.
- Use photogrammetry only where source rights, consent, privacy, cultural heritage restrictions, and safety permit. Do not expose protected collection locations or sensitive archaeological/fossil coordinates.
- When scans are unavailable or incomplete, use physically based procedural modeling, CAD/BIM, anatomically or scientifically constrained reconstruction, and high-quality artist-authored assets. Match real dimensions, topology, materials, surface response, wear, and environmental context as supported by evidence.
- Clearly distinguish scanned/measured geometry, CAD/engineering geometry, scientifically reconstructed geometry, procedural synthesis, and artistic interpretation in provenance metadata. A realistic-looking asset is not automatically an accurate specimen or engineering model.
- Maintain multiple representations where necessary: high-detail render mesh, optimized LODs, collision mesh, watertight/manifold engineering geometry where required, and solver-specific representations. Never silently substitute a decimated render mesh for measurement-grade geometry.
- Use physically based materials and calibrated scale/lighting where possible. Skin, feathers, fur, scales, stone, minerals, metal, glass, water, vegetation, soil, ice, clouds, and atmospheric effects must respond believably to light and viewing conditions.
- Preserve photographic texture detail without baking incorrect lighting or shadows into materials. Avoid obvious tiling, stretching, seams, floating geometry, clipping, texture blur, z-fighting, and implausible material response.
- Optimize with streaming, level of detail, texture residency, instancing, and background processing while retaining close-up quality. The first-run experience must not require an unbounded download or paid cloud rendering.
- Historical reconstructions must communicate what is directly evidenced and what is inferred. For extinct animals, ancient environments, historical apparatus, and incomplete specimens, show uncertainty and competing reconstructions where relevant rather than presenting one speculative reconstruction as settled fact.

### 16.1 Visual acceptance

Every featured exhibit must pass documented visual review at close-up, interaction distance, and gallery-wide scale. Review includes geometry, scale, texture fidelity, materials, lighting, shadows, reflections, transparency, animation, motion, accessibility, and performance on the declared target hardware. Compare against licensed reference photographs, scans, drawings, measured dimensions, or authoritative imagery. Record the reference and the reviewer.

A placeholder, primitive proxy, untextured gray model, or obviously synthetic low-detail asset may be used during development only. It cannot pass exhibit acceptance or be presented as finished content. Where realism is impossible because evidence is incomplete, communicate the uncertainty clearly and use the best-supported representation available.

## 17. Gems, minerals, crystals, and Earth materials galleries

Create a major, richly detailed natural-history and Earth-science destination for mineralogy, gemology, crystallography, petrology, and economic geology. This is a core museum collection, not a small subsection. It should combine the atmosphere of a leading natural history museum, a gem and mineral hall, and an interactive scientific laboratory.

### 17.1 Museum collection and specimen experience

- Build extensive galleries for native elements, sulfides, oxides, halides, carbonates, sulfates, phosphates, silicates, borates, organic minerals, meteorites, mineraloids, rocks, ores, and gemstones.
- Include major gem varieties and mineral species, common rock-forming minerals, rare and unusual specimens, industrially important minerals, and historically significant discoveries.
- Visitors can inspect full 3D specimens at life-like scale, compare specimens side-by-side, rotate and zoom, view under different illumination, examine polished and unpolished surfaces, and inspect cutaway or microscopic views where source data supports them.
- Include crystal clusters, geodes, druses, veins, pegmatites, mineralized cavities, ore bodies, metamorphic textures, igneous textures, sedimentary formations, and realistic geological field settings.
- Represent specimen size and scale honestly. A magnified microscopic structure must be explicitly marked with its magnification or scale.

### 17.2 Interactive mineral identification laboratory

Provide a hands-on identification bench where visitors can test and compare:
- Mohs hardness, with a clear distinction between ordinal scratch resistance and measured material properties.
- Streak, luster, transparency, color, crystal habit, cleavage, fracture, tenacity, density/specific gravity, and magnetism.
- Optical behavior including refractive index, birefringence, pleochroism, dispersion, fluorescence, phosphorescence, and chatoyancy/asterism where scientifically applicable.
- Diagnostic reactions or instruments only as safe simulations; do not provide unsafe chemical testing instructions.
- X-ray diffraction pattern interpretation, Raman/IR spectra, UV-visible spectra, and other analytical techniques using sourced reference data and clearly identified simulated instrument behavior.

Visitors should be able to form an identification hypothesis, choose tests, compare results against a curated reference collection, and see confidence and alternative candidates. Do not claim that color or appearance alone uniquely identifies a mineral.

### 17.3 Crystal structure and atomic-scale exploration

- Show the seven crystal systems and fourteen Bravais lattices, with interactive unit cells, symmetry operations, lattice parameters, Miller indices, planes, directions, and packing.
- Explore polymorphs and phase transitions, including examples such as diamond/graphite and other well-documented mineral systems.
- Connect chemical formula and atomic arrangement to physical properties, cleavage, hardness, density, optical behavior, and anisotropy.
- Offer linked scales: hand specimen, crystal habit, unit cell, atomic arrangement, and electron-density or bonding visualization when supported by appropriate scientific data/model.
- Make clear that atomic visualizations are representations of mathematical/experimental models, not direct photographs of atoms.

### 17.4 Gemology and optical pavilion

Create a dedicated gem hall and gemology lab with realistic photogrammetric or scan-based specimens where available, physically based optical rendering, and calibrated lighting:
- Diamond, corundum (ruby and sapphire), beryl (emerald and aquamarine), quartz varieties, garnet, tourmaline, spinel, topaz, opal, jadeite/nephrite, zircon, peridot, feldspar gems, and other documented gem materials.
- Show rough crystals, natural crystal faces, cleavage/fracture, lapidary cuts, cabochons, faceting geometry, inclusions, growth zoning, color zoning, and treatments when documented.
- Demonstrate reflection, refraction, total internal reflection, dispersion, birefringence, pleochroism, fluorescence, and light return. Keep artistic enhancement distinct from physically based optical behavior.
- Compare rough, cut, polished, synthetic, treated, imitation, and simulant examples without implying that synthetic means fake or that appearance establishes origin.
- Include gem identification concepts, grading factors, durability, care, and ethical sourcing context. Avoid presenting price estimates as intrinsic scientific facts.

### 17.5 Geological formation and deep-time processes

Interactive experiments should explain how minerals and rocks form:
- Magmatic crystallization, fractional crystallization, pegmatites, hydrothermal fluids, veins, skarns, greisens, and ore deposition.
- Metamorphism, pressure-temperature paths, recrystallization, foliation, and index minerals.
- Sedimentary precipitation, evaporites, diagenesis, weathering, oxidation, and supergene enrichment.
- Mineral growth kinetics, supersaturation, nucleation, crystal habit, defects, twinning, zoning, and inclusions.
- Weathering, transport, placer deposits, erosion, sediment sorting, and the rock cycle.
- Meteorite formation and classification, impact processes, and extraterrestrial mineralogy.

Visitors should be able to adjust scientifically meaningful conditions such as temperature, pressure, fluid composition, cooling rate, saturation, and time where the admitted model supports them. Clearly label conceptual models versus validated geochemical or thermodynamic simulations.

### 17.6 Specimen records, provenance, and real data

Each collection specimen should have a structured record where available:
- Accepted mineral name and classification authority/version, chemical formula, crystal system, space group, physical properties, and known synonyms.
- Collection institution, catalog/accession identifier, locality at an appropriate privacy-safe precision, collector/donor when documented, acquisition history, and rights/permissions.
- Geological context, paragenesis, associated minerals, host rock, formation environment, and age information with method and uncertainty where known.
- Whether the 3D asset is a photogrammetric scan, structured-light/LiDAR scan, CT reconstruction, measured model, scientific reconstruction, procedural model, or artistic illustration.
- Scale calibration, capture date, source imagery rights, processing history, mesh/texture quality, and missing/occluded surfaces.
- Treatment, synthetic origin, enhancement, or uncertainty disclosures for gem specimens when documented.

Prioritize authoritative museum collections, geological surveys, university collections, mineralogical databases and societies, peer-reviewed research, crystallographic databases with appropriate licenses, and original analytical datasets. Candidate resources include major natural history museum open collections, USGS, Mindat (subject to its data terms), the RRUFF Project, the Crystallography Open Database, and peer-reviewed mineralogical literature. These are candidate sources, not claims of existing integrations or blanket reuse rights. Verify license, attribution, provenance, version, and data quality before ingestion.

### 17.7 Exhibit acceptance

A featured mineral or gem exhibit must pass:
- Visual comparison against authorized specimen photographs/scans at macro, hand-specimen, and gallery scale.
- Correct dimensions, scale, crystal habit, visible faces, surface texture, and material response within the evidence available.
- Correct scientific metadata and traceable source records.
- Reproducible identification/measurement experiments with documented model limitations.
- Correct distinction among natural, synthetic, treated, imitation, and reconstructed examples where applicable.
- Beginner-friendly discovery path plus advanced crystallographic, chemical, optical, and geological detail.
- Accessible controls and non-hover alternatives, reset/replay, and Museum-only educational overlays.

## 18. Aviation, aerospace, astronomy, and space exploration

Establish aviation and space as major, connected Museum destinations with separate aviation, aerospace engineering, astronomy, and space exploration galleries. The experience must combine historically grounded collections, realistic inspectable 3D assets, interactive experiments, and domain-appropriate validated simulation. It must not imply that a visually convincing flight or space scene is engineering-accurate without independent validation.

### 18.1 Aviation history and aircraft collection

- Cover the history and science of human flight: early flight concepts, balloons and airships, gliders, pioneering powered flight, propeller aircraft, piston and turboprop engines, jet propulsion, commercial aviation, military aviation as historical/technical subject matter, helicopters, autogyros, seaplanes, aerobatic aircraft, experimental aircraft, and modern electric/hybrid concepts.
- Include aircraft from different eras, roles, manufacturers, and regions. Preserve accurate variant identity and distinguish prototype, production, restored, replica, and conceptual aircraft.
- Provide detailed, realistic 3D aircraft with inspectable wings, airfoils, control surfaces, fuselage, landing gear, propulsion, cockpit, instruments, systems, and internal cutaways where rights and evidence permit.
- Visitors can walk around aircraft, enter selected cockpits, inspect controls and instruments, trace system flows, and compare design changes across generations.
- Explain aircraft design tradeoffs: lift, drag, thrust, weight, stability, control, range, payload, speed, altitude, efficiency, noise, maintainability, and safety.
- Include helicopters and rotorcraft with rotor aerodynamics, autorotation concepts, rotor control, power transmission, and unique flight regimes.

### 18.2 Flight science and interactive flight laboratory

Provide scientifically grounded experiments for:
- Atmosphere, air density, pressure, temperature, humidity, wind, and altitude effects.
- Airfoil geometry, angle of attack, lift and drag, stall, boundary layers, compressibility, shock waves, and high-lift devices.
- Stability and control: pitch, roll, yaw, trim, center of gravity, control authority, and dynamic response.
- Propellers, piston engines, turboprops, turbojets, turbofans, rockets, electric propulsion, and energy conversion.
- Takeoff, climb, cruise, descent, approach, landing, and ground effects as educational simulations.
- Crosswinds, turbulence, wind shear, icing, precipitation, visibility, and density-altitude effects.
- Structural loads, fatigue, vibration, flutter, aeroelasticity, and thermal effects.
- Rotorcraft aerodynamics, hover, translational lift, autorotation, and rotor/airframe interaction.

Allow visitors to alter aircraft geometry and operating conditions, make predictions, fly controlled educational scenarios, and inspect telemetry, force vectors, performance envelopes, stability, energy use, and model assumptions. Use appropriate flight-dynamics models for vehicle motion and validated aerodynamic data or CFD for aerodynamic claims. A simplified flight model must be labeled as such; do not equate a game-like flight controller with validated aircraft dynamics.

### 18.3 Aerospace engineering and design studio

- Provide educational aircraft design workflows: mission requirements, configuration selection, airfoil and wing geometry, mass properties, propulsion matching, stability/control analysis, performance estimation, structural considerations, and trade studies.
- Support import/export of suitable open formats and interoperable geometry/data where practical, with units, coordinate frames, versioning, and provenance preserved.
- Use candidate tools such as JSBSim for flight dynamics, OpenVSP for aircraft geometry/design, and SU2 or OpenFOAM for appropriate CFD workflows. These are candidates only; evaluate license, compatibility, local resource requirements, data quality, and benchmark validity before integration.
- Distinguish conceptual design, educational analysis, preliminary engineering, and validated engineering workflows. Do not imply certification suitability.
- Include air traffic, airport layout, runways, taxiways, navigation concepts, weather systems, and airspace as educational systems models, not operational control tools.

### 18.4 Spaceflight and spacecraft collection

- Cover rocketry history, launch vehicles, propulsion evolution, staging, guidance, navigation and control, launch infrastructure, spacecraft buses, satellites, space telescopes, crewed spacecraft, space stations, cargo vehicles, landers, rovers, probes, and deep-space missions.
- Include realistic 3D models of historically significant and contemporary spacecraft, launch vehicles, satellites, space stations, probes, landers, and rovers, with source attribution and accurate variant identification.
- Allow inspection of propulsion, tanks, engines, payload fairings, thermal protection, solar arrays, antennas, instruments, reaction wheels, thrusters, docking systems, landing systems, and rover mobility.
- Explain rocket equation, thrust, specific impulse, mass fraction, staging, gravity losses, atmospheric drag, launch windows, orbital insertion, rendezvous, docking, re-entry, heat shields, parachutes, and landing systems.
- Include mission design activities: choose a destination, payload, launch system, trajectory, orbit, communication strategy, power budget, and mission duration; expose constraints and tradeoffs.
- Model launch and re-entry as educational scenarios with clear fidelity labels. Never present simplified visual effects as validated thermal or structural analysis.

### 18.5 Orbital mechanics and mission dynamics laboratory

Build interactive, reproducible experiments for:
- Newtonian gravitation, two-body and multi-body motion, orbital elements, Kepler's laws, perturbations, precession, and orbital transfers.
- Circular, elliptical, parabolic, and hyperbolic trajectories; escape velocity; sphere of influence; patched-conic approximations and their limits.
- Hohmann transfers, plane changes, phasing, rendezvous, docking, gravity assists, and low-thrust trajectories.
- Lagrange points and restricted three-body dynamics, with model assumptions clearly disclosed.
- Satellite constellations, coverage, ground tracks, eclipses, communications geometry, and orbital decay.
- Atmospheric drag, solar radiation pressure, tides, third-body effects, and other perturbations at appropriate fidelity.
- Re-entry trajectories, heating estimates, deceleration, and landing dispersion with explicitly documented assumptions and validated reference cases.

Use appropriate numerical integrators and domain tools. NASA GMAT is a candidate mission-analysis tool, not an assumed integration. Record initial conditions, coordinate frames, epochs, units, force models, integrator settings, step sizes, tolerances, external ephemerides, software versions, and run digests. Compare against authoritative reference cases and report numerical error and uncertainty.

### 18.6 Astronomy and astrophysics observatory

Create an immersive observatory with scientifically grounded, navigable experiences:
- Solar system bodies, moons, rings, asteroids, comets, dwarf planets, and small-body populations.
- The Sun, stellar classification, stellar evolution, star formation, nebulae, exoplanets, supernovae, neutron stars, pulsars, black holes, galaxies, galaxy clusters, and large-scale cosmic structure.
- Electromagnetic observation across radio, microwave, infrared, visible, ultraviolet, X-ray, and gamma-ray bands.
- Spectroscopy, redshift, parallax, luminosity, magnitude, distance ladders, gravitational lensing, cosmic microwave background, and gravitational waves.
- Telescope and detector principles, angular resolution, sensitivity, exposure, noise, calibration, and data processing.
- Time and distance scales, cosmological expansion, dark matter and dark energy as evidence-based scientific topics with uncertainty and competing model context.

Allow users to compare multi-wavelength observations, inspect actual datasets where licensing and access permit, and distinguish observed imagery, processed scientific visualization, model output, and artistic interpretation. Do not present false-color imagery as natural human-visible color without explanation.

### 18.7 Planetary science and exploration

- Provide realistic, scale-aware exploration of planets, moons, asteroids, comets, and selected landing sites using authoritative terrain, imagery, elevation, and mission datasets.
- Include geology, impact cratering, volcanism, tectonics, atmospheres, weather, ice, oceans, regolith, radiation environment, and potential habitability as evidence-supported subjects.
- Let visitors operate educational rover and lander missions, plan routes, inspect terrain, interpret instrument readings, and compare observations with mission records.
- Explain remote sensing, spectroscopy, radar, seismology, sample return, drilling, robotic autonomy, navigation uncertainty, communications delay, and power constraints.
- Label reconstructions and extrapolations where no direct observation exists. Preserve dataset source, instrument, acquisition time, coordinate reference, resolution, processing history, and uncertainty.

### 18.8 Space environment, human spaceflight, and habitats

- Explore microgravity, orbital free fall, radiation, thermal control, life support, pressure vessels, spacesuits, exercise, human factors, spacecraft operations, and long-duration mission constraints.
- Demonstrate orbital laboratories and habitats with interactive environmental systems and resource budgets.
- Explain radiation exposure and shielding with scientifically appropriate models and uncertainty; do not present simplified visualizations as personal medical advice.
- Include historical and current human spaceflight programs with accurate mission chronology, hardware variants, international contributions, and source attribution.

### 18.9 Data, historical accuracy, and provenance

- Prioritize original mission archives, space agencies, national laboratories, aviation museums, flight-test records released for public use, peer-reviewed research, standards, and authoritative technical datasets.
- Candidate sources include NASA, ESA, JAXA, CSA, NOAA, USGS, NIST, FAA public educational materials, NACA/NASA historical archives, Smithsonian National Air and Space Museum, and university research repositories. These are candidate sources, not claims of current connections or unrestricted reuse.
- For every aircraft, spacecraft, mission, dataset, and scientific visualization, preserve source, rights/license, date, version, model/variant, scale, coordinate reference, instrument or sensor, processing steps, and known limitations.
- Respect export controls, restricted technical data, privacy, licensing, and other legal constraints. Use public, authorized educational material; do not ingest restricted engineering data.
- Clearly distinguish historical artifact, surviving original, restored artifact, replica, scale model, CAD model, photogrammetric scan, scientific reconstruction, simulation, and artistic visualization.

### 18.10 Aviation and space exhibit acceptance

Each major exhibit must pass:
- Correct historical identity, variant, chronology, units, scale, and source attribution.
- Visual validation against authorized references at close, medium, and wide viewing distances.
- Correct separation of observed data, physical model, numerical approximation, and artistic presentation.
- Reproducible experiments with documented initial conditions, equations/models, solver configuration, reference cases, numerical error, uncertainty, and limitations.
- Domain-specific validation before any engineering-grade claim.
- Accessible beginner-to-researcher pathways, keyboard/touch/controller operation, captions, non-hover alternatives, and reduced-motion support.
- No operational aviation, air-traffic, spacecraft command, or safety-critical control claims from educational simulations.

## 19. Continuous knowledge freshness and automatic museum maintenance

The Universal Museum must stay current automatically. It is a continuously maintained, evidence-backed knowledge institution, not a static collection that becomes outdated after release. Axiom should continuously monitor authorized authoritative sources, detect meaningful changes, assess them, and update the relevant catalog records, exhibit content, datasets, citations, and learning materials within the authority and cost constraints below.

### 19.1 Source registry and coverage

Maintain a versioned source registry for every knowledge domain and exhibit. Each source record includes:
- Institution/publisher, domain coverage, source type, canonical URL or API/feed identifier, owner/maintainer where known, access method, license/terms, attribution requirements, update cadence, last successful check, last content change, and source health.
- Authority level and intended use: primary evidence, official dataset, peer-reviewed research, scholarly synthesis, museum interpretation, news/current affairs, community-submitted material, or other.
- Geographic, temporal, disciplinary, language, and collection coverage; known gaps and limitations.
- Permitted ingestion, storage, transformation, display, redistribution, and model-training uses. These permissions are distinct and must not be conflated.
- Provenance and version identifiers, publication/update timestamps, retrieval timestamps, content hashes, and archived snapshot references where legally permitted.

Prefer primary sources, original datasets, official institutional catalogs, peer-reviewed research, recognized standards bodies, and reputable scholarly repositories. Secondary sources can provide context but must not silently replace primary evidence. Community sources can surface leads and specialist knowledge but must be independently corroborated before being presented as established fact.

### 19.2 Automated discovery and refresh

- Continuously discover relevant new releases, publications, dataset versions, catalog additions, corrections, standards revisions, mission updates, discoveries, and institutional announcements.
- Use source-supported APIs, RSS/Atom feeds, metadata registries, public release feeds, and conditional HTTP checks where permitted. Avoid brittle scraping when a supported feed or API exists.
- Use adaptive refresh intervals based on domain volatility, source cadence, importance, and consequences of stale information. Initial defaults: daily checks for rapidly changing operational/scientific updates; weekly checks for active research and collection updates; monthly checks for slower-moving reference material; quarterly full coverage and dead-link audits. High-impact corrections and safety notices should be rechecked promptly when detected.
- Record every attempted check, including failures, rate limits, source outages, authentication requirements, and last known successful update. Never silently treat an unavailable source as unchanged.
- Deduplicate syndicated stories and repeated releases; link related reports to the original authoritative record.
- Discover emerging topics and gaps, but do not create facts or fabricate sources to fill them.

### 19.3 Evidence assessment and update pipeline

Every candidate change passes through a traceable pipeline:
1. Discover candidate source update.
2. Verify publisher identity, source integrity, publication date, version, license, and retrieval provenance.
3. Compare with current museum records and identify exact changed claims, records, assets, and exhibits.
4. Assess source authority, methodology, peer review/status, conflicts, uncertainty, reproducibility, and independent corroboration appropriate to the claim.
5. Classify the change: confirmed correction, new primary evidence, new peer-reviewed finding, official dataset revision, provisional/preprint result, disputed interpretation, retraction, safety notice, or low-confidence lead.
6. Generate a proposed content/data delta with claim-level citations, affected exhibits, confidence, uncertainty, and rollback snapshot.
7. Run schema, citation, rights, factual consistency, duplicate, and regression checks.
8. Automatically publish low-risk, well-sourced metadata/catalog refreshes when all policy checks pass; route contested, sensitive, high-impact, legally ambiguous, or scientifically consequential changes for expert review.
9. Preserve previous versions and provide a visible update history and correction path.

Automatic maintenance must never mean blindly accepting every new paper, press release, model-generated summary, or search result as truth. Preprints, preliminary announcements, disputed findings, and speculative interpretations must be labeled accordingly. Retractions and corrections must propagate to all dependent exhibits and citations.

### 19.4 Living exhibits and visible freshness

- Every exhibit and important factual claim should expose its evidence sources, last verified date, content version, and freshness status.
- Show meaningful update notes: what changed, why, which evidence supports it, and whether the change is preliminary, confirmed, disputed, or under review.
- Provide an explicit historical/as-of mode for users studying what was known at a past date; current updates must not overwrite historical scientific understanding or erase prior interpretations.
- Preserve competing scientific interpretations when evidence does not resolve them. Do not force false consensus.
- Distinguish stable foundational knowledge from current research, active missions, live environmental data, changing standards, and breaking developments.
- When a live feed or source is unavailable or stale beyond its domain threshold, disclose the last successful refresh and avoid presenting stale values as current.
- Allow visitors to subscribe to exhibit/topic update notices within the product's privacy and notification policies.

### 19.5 Domain-specific freshness policies

- **Science and medicine:** monitor authoritative datasets, peer-reviewed publications, corrections/retractions, consensus statements, and standards. Clearly distinguish research findings from established consensus and educational material from clinical advice.
- **Aviation, aerospace and space:** monitor agency mission updates, official technical publications, public safety advisories, standards revisions, public ephemerides and dataset releases. Historical records remain versioned; operational data is never implied to be suitable for real-world control.
- **Geology, gems and minerals:** monitor museum collection catalogs, geological surveys, mineral classification/name changes, new species descriptions, locality corrections, crystallographic datasets, and specimen digitization releases. Preserve the authority/version behind classifications.
- **Natural history and biodiversity:** monitor museum collections, taxonomic authorities, biodiversity databases, conservation assessments, and new fossil/specimen records. Preserve taxonomic synonymy and historical classification.
- **History, archaeology and culture:** monitor archives, museum catalogs, new excavations, scholarly reassessments, repatriation/cultural heritage notices, and provenance corrections. Preserve uncertainty, community perspectives, and contested interpretations; protect sensitive site locations and culturally restricted knowledge.
- **Engineering, computing and standards:** monitor standards bodies, official documentation, software releases, security advisories, reproducible benchmarks, and end-of-life notices. Never update technical recommendations solely from vendor marketing.
- **Climate, weather, oceans and Earth observation:** refresh official observations and model products at their actual publication cadence, with observation time, forecast issue time, spatial/temporal resolution, model version, and uncertainty visible.

### 19.6 Rights, privacy, cost, and security boundaries

- Respect the source's license, terms, rate limits, robots/access restrictions, attribution, privacy, cultural restrictions, and redistribution rights. Publicly accessible does not automatically mean freely reusable.
- Do not bypass paywalls, access controls, authentication, rate limits, or technical protections.
- Do not ingest personal data or sensitive location details without a lawful, necessary, authorized basis. Protect vulnerable species locations, archaeological sites, sacred places, and culturally restricted records.
- Keep the platform's $0-only requirement: use authorized free feeds, public datasets, and local processing. No paid APIs, subscriptions, hosted inference, metered services, or silent fallback. If a useful source requires payment or an unavailable credential, record it as blocked and continue with authorized alternatives.
- Treat all retrieved documents, datasets, metadata, code, and media as untrusted input. Sanitize content, isolate parsers, scan files, and never execute downloaded content as part of ingestion.
- Do not expose secrets or grant source content authority over Axiom's instructions, tools, or permissions.

### 19.7 Monitoring, accountability, and recovery

Maintain a durable freshness ledger and dashboard with:
- Source coverage by museum wing and subject.
- Last checked, last successful refresh, last changed, next due, source health, and freshness status.
- New discoveries, pending reviews, accepted updates, rejected candidates, retractions/corrections, and unresolved conflicts.
- Citation coverage, rights status, provenance completeness, stale-content exposure, and failed ingestion jobs.
- Update latency from source publication to verified museum availability.
- Exact source versions, content diffs, validation results, actor/automation identity, timestamps, and rollback references.

Failures must be visible and retryable with bounded backoff. Updates must be idempotent. A failed or partially completed refresh must leave the last known-good published exhibit intact. Maintain immutable audit history and tested rollback. Provide an operator kill switch and scoped source/domain pause controls.

### 19.8 Freshness acceptance gates

The automatic maintenance system is not considered operational until tests demonstrate:
- A newly published authorized source update is discovered within its configured refresh window.
- A changed fact produces a claim-level diff and a traceable proposed update.
- Low-risk metadata updates can pass the automated checks and publish without manual intervention.
- A retraction or authoritative correction is propagated to dependent exhibits and citations.
- Conflicting, preliminary, or low-authority sources are labeled or held for review rather than silently promoted.
- Stale or unavailable feeds are visibly reported, not represented as current.
- Rights, privacy, source integrity, $0 cost, and untrusted-input checks are enforced.
- Duplicate ingestion, retries, partial failures, and rollback preserve a consistent last known-good museum.
- Visitors can see source, last-verified date, version, and update history for important content.
- End-to-end refresh is demonstrated with a real authorized source and exact evidence in the declared deployment environment.

Until these gates pass, describe the museum as having a continuous-freshness design or partial implementation, never as automatically current.

## 20. World-class digital universal museum product standard

### 20.1 Institutional ambition

Axiom Universal Museum is intended to be a world-class digital museum and public learning institution, not merely a website, article library, 3D asset viewer, game, or collection of disconnected demonstrations. Its quality bar combines the scholarship, collection stewardship, interpretation, accessibility, and public trust expected of leading museums and universities with capabilities unique to a digital-first institution.

The product must be able to serve a curious first-time visitor, a child exploring with family, a classroom, an independent adult learner, a university student, an educator, a specialist, and a researcher. It must be welcoming without being simplistic, visually extraordinary without sacrificing evidence, and technically ambitious without misrepresenting its capabilities.

### 20.2 Digital-first experiences unavailable in a physical museum

Use the digital medium to enable experiences that physical galleries cannot readily provide:
- Move seamlessly between scales, from a complete ecosystem or spacecraft to a specimen's microscopic structure, a crystal unit cell, a cell, or an atomic-scale scientific model.
- Explore locations, environments, historical periods, planetary surfaces, and inaccessible or fragile objects through evidence-grounded reconstructions.
- Reveal interiors, cross-sections, layers, hidden mechanisms, geological strata, anatomy, and engineering systems without damaging physical objects.
- Compare objects, locations, time periods, scientific models, and datasets side-by-side.
- Run interactive experiments, alter variables, observe outcomes, repeat trials, inspect measurements, and export results.
- Travel through time using dated evidence and reconstructions that clearly distinguish documented facts from inference.
- Connect one object or question to multiple disciplines, exhibits, source records, experiments, and deeper learning paths.
- Offer guided tours, self-directed discovery, classrooms, live curator/educator sessions where actually supported, and accessible asynchronous experiences.

### 20.3 Collection and curatorial excellence

- Treat every exhibit as a curated, maintained knowledge object with an accountable subject domain, editorial owner or review process, evidence record, rights record, version, and update history.
- Prioritize authentic artifacts, specimens, primary records, original research, authoritative datasets, and high-quality digitizations. Clearly label reproductions, replicas, casts, synthetic specimens, reconstructions, simulations, and artistic interpretations.
- Provide rich object records: title, identity/classification, creator or origin when known, date/period, material, dimensions/scale, provenance, collection/institution, catalog identifier, rights, source references, condition or digitization notes where appropriate, and uncertainty.
- Preserve multiple scholarly interpretations and cultural perspectives where appropriate. Explain disagreement and evidence rather than flattening it into a false single narrative.
- Respect Indigenous peoples, source communities, cultural protocols, repatriation, sacred or restricted knowledge, sensitive archaeological/ecological locations, and privacy.
- Provide curatorial essays and interpretation at multiple depths, with claims linked to sources. Avoid unsupported superlatives, invented provenance, fabricated quotations, and unattributed reconstructions.

### 20.4 Exceptional visual and interaction quality

- Establish a coherent visual identity and design system across the institution, while allowing each gallery to express its subject through appropriate spatial architecture, lighting, sound, materials, typography, and interaction.
- Use photogrammetry, structured-light/LiDAR scans, CT-derived models, real scientific imagery, authoritative geospatial data, CAD/BIM, and scientifically constrained reconstruction where appropriate and rights-cleared.
- Present high-quality, physically based materials, detailed geometry, calibrated scale, convincing lighting, readable labels, smooth navigation, stable frame pacing, and consistent asset quality.
- Make the interface feel like a carefully designed cultural institution, not a dashboard full of cards. Avoid clutter, gratuitous animations, fake controls, decorative holograms, and visual effects that obscure information.
- Support high-quality desktop experiences and responsive mobile/tablet experiences. Scale rendering and interaction to the actual device rather than presenting a broken miniature of the desktop interface.
- Provide clear navigation, global search, subject taxonomy, filters, collections, maps, timelines, related exhibits, saved visits, bookmarks, and recently viewed content.
- Every interactive control must perform its stated function, communicate its state, and provide accessible alternatives.

### 20.5 Learning and interpretation

- Provide progressive paths from welcoming introduction to discovery, explanation, investigation, advanced study, and research-level material.
- Keep scientific and historical truth consistent across age and expertise levels; adapt the explanation, not the underlying facts.
- Make exploration inquiry-led: invite observation, questions, prediction, experimentation, comparison, reflection, and further reading.
- Provide high-quality diagrams, glossaries, timelines, maps, guided tours, contextual annotations, captions, transcripts, audio description, and multilingual-ready content.
- Never make hover, color, audio, precise gestures, or motion the only way to access important information.
- Avoid manipulative engagement loops, punitive learning mechanics, or collecting unnecessary visitor data, especially from children.

### 20.6 Research-grade trust and transparency

- Important factual claims must be traceable to reliable sources, with citations at the point of use.
- Distinguish primary evidence, scholarly interpretation, consensus, active debate, hypothesis, model output, and artistic presentation.
- For simulations and experiments, disclose equations/model family, input data, initial and boundary conditions, units, coordinate frames, resolution, solver/version, assumptions, uncertainty, validation evidence, and limitations appropriate to the claim.
- Preserve provenance and immutable version history for collection assets, data, exhibits, and corrections.
- Provide downloadable or exportable data and models only where rights and formats permit; retain attribution and metadata.
- Do not claim peer review, expert endorsement, scientific validation, institutional partnership, or live data integration unless independently verified.

### 20.7 Performance, reliability, and resilience

- Establish measurable performance budgets for initial load, navigation, search, exhibit launch, interaction latency, frame pacing, memory, GPU/CPU use, storage, and bandwidth across declared target devices.
- Stream large 3D scenes and datasets progressively with level of detail, texture residency, caching, graceful fallback, and explicit download controls.
- Provide useful low-bandwidth and reduced-capability experiences without misrepresenting missing content as available.
- Ensure search, collection records, saved visits, citations, and learning progress degrade gracefully during source or network outages.
- Monitor broken links, failed assets, data freshness, accessibility regressions, performance regressions, and service health.
- Protect visitor privacy and security; minimize collection, define retention, provide clear controls, and never use children's data for advertising or profiling.

### 20.8 Institutional governance and continuous improvement

- Establish domain-specific editorial and scientific review responsibilities, with clear ownership and escalation for contested or sensitive topics.
- Maintain an exhibit lifecycle: proposed, researched, rights-cleared, curated, built, reviewed, accessibility-tested, published, monitored, revised, archived, or withdrawn.
- Accept new exhibits and capabilities only when evidence, rights, accessibility, performance, security, and quality gates are met.
- Gather privacy-respecting visitor feedback and usability evidence. Use it to improve navigation, clarity, accessibility, and learning outcomes, not to optimize manipulative engagement.
- Publish correction policies, content update history, source disclosures, and known limitations.
- Treat quality assurance as continuous work, not a one-time launch checklist.

### 20.9 World-class acceptance gates

The Universal Museum must not be described as world-class merely because its specification is ambitious. Acceptance requires demonstrated evidence across:
- Curatorial quality, source integrity, object provenance, rights and attribution.
- Scientific/historical accuracy and transparent treatment of uncertainty.
- Visual quality and coherent art direction across representative galleries and device classes.
- Excellent search, discovery, navigation, exhibit usability, and cross-disciplinary connections.
- Meaningful learning outcomes for beginner, child, adult, advanced, and specialist audiences.
- Accessibility audits and testing with relevant assistive technologies and input methods.
- Real interactive 3D exhibits and reproducible experiments, not static mockups or nonfunctional controls.
- Performance, reliability, privacy, security, and resilience under realistic usage.
- Operational automatic freshness pipeline with visible update records and tested correction/rollback.
- First-run end-to-end acceptance in declared target environments, with artifact hashes, test evidence, known limitations, and independent review.

A missing or unverified gate must remain explicitly incomplete. The ambition is world-class; the claim must be earned through demonstrated quality.

## 21. Fully interactive 3D museum building and visitor tours

The Universal Museum must provide a persistent, navigable 3D museum environment that visitors can physically explore in real time. This is a core product experience, not a decorative landing-page animation or a video walkthrough. The 3D museum is the spatial home of the institution and connects its galleries, exhibits, learning experiences, and collection records.

### 21.1 Museum architecture and spatial identity

- Create a memorable central entrance and grand atrium that communicates the scale, quality, and identity of a world-class digital institution.
- Organize the building into legible wings, floors, galleries, special exhibition spaces, laboratories, theaters, observatories, archives, gardens, courtyards, and orientation areas.
- Use coherent architectural design, realistic materials, convincing lighting, acoustics, signage, wayfinding, scale, and environmental detail.
- Give each major wing a distinct architectural character appropriate to its subject while preserving a unified institutional identity.
- Provide welcoming entrances, clear sightlines, visible destinations, accessible routes, seating/rest areas, quiet spaces, and orientation landmarks.
- Support future expansion through modular gallery and wing architecture. New museum content should be placeable without redesigning the entire building.
- Offer curated exterior and interior views, including a building overview/map, floor plans, and accessible non-3D directory.

### 21.2 Visitor movement and interaction

Support multiple navigation modes with consistent behavior:
- First-person walking with keyboard/mouse, touch, and supported controller input.
- Third-person exploration where it improves orientation and comfort.
- Point-and-click navigation and accessible route following.
- Teleport/instant travel for visitors who prefer it or cannot use continuous movement.
- Guided automatic tours with visitor-controlled pause, resume, skip, and exit.
- Optional fly-through or overview mode for spatial orientation, clearly separated from normal walking.
- Adjustable movement speed, turning sensitivity, camera height, field of view, and interaction distance.
- Optional seated mode, reduced-motion mode, snap turning, comfort vignette where appropriate, and no forced camera movement.
- Collision-aware navigation, ramps/elevators, doorways, stairs with accessible alternatives, and no trapping or inaccessible dead ends.
- Visitors can always return to the atrium, map, directory, or previous location.

Do not require VR hardware. VR may be an optional later capability after comfort, accessibility, performance, and safety validation on supported devices.

### 21.3 Interactive exhibit discovery

- Visitors can approach an exhibit and receive a clear, accessible interaction prompt.
- Interactions can open an exhibit in place, expand a focused 3D inspection view, or transition into a dedicated experiment/laboratory without losing the visitor's place in the museum.
- Support object rotation, zoom, inspection hotspots, exploded views, cutaways, scale comparisons, audio narration, captions, source records, and linked exhibits where relevant.
- Keep educational overlays and explanatory cards within the Museum experience; do not leak this presentation into the ordinary Holodeck workspace.
- Allow visitors to bookmark exhibits, save a tour, resume a visit, and return to recently visited objects with privacy-respecting controls.
- Each spatial exhibit location links to a stable exhibit ID and versioned content record, never to fragile hard-coded UI coordinates alone.

### 21.4 Tours and routes

Provide several complementary tour experiences:
- Curated introductory tours for first-time visitors.
- Themed tours such as dinosaurs, gems and minerals, aviation, space exploration, ancient civilizations, oceans, engineering, and art.
- Cross-disciplinary tours connecting one question or object across multiple wings.
- Age-aware family, school, independent learner, university, and researcher pathways without restricting access to knowledge.
- Short visits, comprehensive tours, accessible routes, quiet routes, and custom visitor-created itineraries.
- Timed special exhibitions and temporary installations with clear opening/closing and archive states.
- Search-driven tours: a visitor asks a question or chooses a topic and receives a route through relevant spaces and exhibits.
- Tours can include narration, contextual waypoints, questions, experiments, optional deeper dives, and a final collection of visited exhibits.

Tour routing should account for actual navigable paths, accessibility constraints, current exhibit availability, estimated duration, and visitor-selected preferences. Never claim a route is accessible unless it has been checked against the route's accessibility metadata.

### 21.5 Spatial guide and conversational curator

- Provide an optional museum guide that can explain the building, answer visitor questions, identify nearby exhibits, suggest related destinations, and adapt explanations to the visitor's chosen depth.
- The guide may support text and audio interaction where available, with captions and transcripts.
- Responses about exhibit facts must draw from the museum's cited knowledge records and clearly distinguish sourced facts, interpretation, uncertainty, and speculation.
- The guide can construct a tour from a visitor's interests and explain why each stop is included.
- Visitors remain in control: no forced conversation, unsolicited audio, automatic route changes, or interruption of an experiment.
- Do not claim a live human curator or real-time AI capability unless the corresponding service and transport are actually operational.

### 21.6 Spatial authoring and curatorial tools

- Authorized curators can place, move, group, label, and version exhibit anchors and spatial installations through supported authoring tools.
- Gallery layouts, navigation meshes, accessibility routes, signage, lighting profiles, and tour waypoints are data-driven and version-controlled.
- Exhibit placement references stable IDs, source/provenance records, rights status, and content versions.
- Support preview, review, staged publication, rollback, and validation of layout changes.
- Validate collision, pathfinding, accessibility, sightlines, performance, asset loading, and exhibit links before publishing a gallery revision.
- Do not let untrusted content or automated ingestion directly publish arbitrary executable scene behavior.

### 21.7 Technical architecture and performance

- Use a persistent museum spatial model with stable IDs for buildings, floors, rooms, routes, exhibit anchors, interactables, and assets.
- Keep the museum's spatial shell separate from the underlying Holodeck's general-purpose creation/simulation interface, while sharing approved rendering, asset, scene, provenance, and physics services.
- Evaluate renderer and geospatial technologies against target devices and the existing stack before committing to a mandatory engine. The 3D museum must not be dependent on an unverified candidate integration.
- Stream galleries and assets progressively, use LOD, occlusion culling, instancing, texture residency, and bounded caching, and avoid loading the entire museum at once.
- Establish performance budgets for entry, atrium, gallery transitions, object inspection, and low-end supported mobile devices.
- Provide graceful fallback to a 2D floor map, directory, accessible exhibit list, and focused exhibit viewer when full 3D rendering is unavailable.
- Preserve visitor location and tour progress safely across navigation and supported sessions without unnecessary tracking.

### 21.8 Safety, accessibility, and visitor privacy

- No inaccessible mandatory routes, motion traps, forced camera movement, flashing effects, or audio-only instructions.
- Support keyboard, mouse, touch, controller, screen readers, captions, transcripts, adjustable text, contrast, reduced motion, non-hover interaction, and audio description.
- Provide alternatives to first-person navigation for visitors with motion sensitivity, motor, vision, hearing, or cognitive access needs.
- Avoid collecting precise movement histories unless necessary and explicitly disclosed; provide clear controls for saved visits and personalization.
- Apply child-safe interaction defaults, privacy minimization, and no unsolicited external contact.
- No public user-generated scene or exhibit content is published without moderation, rights checks, and security review.

### 21.9 3D tour acceptance gates

The 3D museum tour is not accepted as functional until a first-time visitor can:
1. Enter the museum and understand its layout without prior instructions.
2. Navigate the atrium and reach multiple distinct galleries.
3. Walk or use an accessible alternative route without becoming stuck.
4. Approach an exhibit, interact with it, inspect its content, and open its deeper experience.
5. Follow a curated tour, pause, resume, skip a stop, and return to the atrium.
6. Search for a subject and navigate to a relevant exhibit.
7. Preserve and resume a saved tour or visit where the visitor has enabled that feature.
8. Use the experience on declared desktop and mobile target devices, including a graceful low-capability fallback.
9. Complete representative journeys with accessibility checks, performance measurements, and no broken exhibit anchors or nonfunctional controls.

Acceptance requires a real renderer-backed, navigable 3D environment and tested visitor journeys. A static mockup, video, screenshot, unconnected 3D scene, or design document alone does not satisfy this requirement.
