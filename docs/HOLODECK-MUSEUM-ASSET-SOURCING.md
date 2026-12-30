# University Museum: Real Asset Acquisition and Provenance Plan

## Objective

Replace procedural stand-ins with high-quality, rights-cleared 3D assets that reproduce the user's approved Axiom Universal Museum atrium reference. Do not treat a successful download as admission: each asset must pass visual quality, scale, topology, material, runtime, source, and license checks.

## Priority asset manifest

| Reference element | Priority asset | Preferred source path | Acceptance |
|---|---|---|---|
| Suspended Earth | High-resolution textured Earth globe, cloud layer, atmosphere | NASA/JPL Earth 3D and texture resources; USGS/NASA Blue Marble data | Realistic continents, cloud detail, correct orientation, scale and attribution |
| Dinosaur centerpiece | Museum-scanned dinosaur skeleton or high-quality articulated reconstruction | Smithsonian Open Access 3D collections; other museum CC0/authorized scans | Correct taxon/specimen identity, complete visible silhouette, provenance, no invented specimen claims |
| Space shuttle | Detailed Space Shuttle Discovery model | Smithsonian Open Access item; NASA 3D Resources | Correct orbiter silhouette, coherent materials, component detail, rights record |
| Vintage aircraft | Museum-scanned aircraft or high-quality licensed aircraft model | Smithsonian Open Access / National Air and Space Museum collections | Correct aircraft identity and period details |
| Amethyst geode | Photogrammetry or high-quality scanned geode/crystal cluster | Museum mineral collections, CC0 scan repositories, or commissioned procedural asset | Real crystal habit, translucency/refraction where supported, scale, specimen provenance |
| Fossil skull | Museum specimen scan or cast clearly labeled as such | Smithsonian Open Access / natural history museum scans | Correct specimen identity, accurate scan/cast/reconstruction disclosure |
| Aquarium | High-quality marine environment, fish and shark models | Rights-cleared marine collections and custom assets | Anatomically plausible motion and credible underwater lighting |

## Candidate source policy

### NASA 3D Resources

NASA's 3D Resources collection provides mission-related models, textures and imagery for free download and points users to NASA's media usage guidelines. Use it for space hardware, planetary objects, mission context and suitable textures. Preserve NASA/JPL/USGS credit where required and do not imply NASA endorsement. Source: https://science.nasa.gov/3d-resources/ and https://www.nasa.gov/3d-resources/.

### Smithsonian Open Access

Smithsonian Open Access provides millions of digital assets, including 3D models. Only assets explicitly marked CC0 may be treated as unrestricted for reuse. The Smithsonian FAQ explicitly notes that some collection items remain restricted because of copyright, donor/lender contracts, cultural sensitivity, or other conditions. Verify the individual object's usage flag and media package before downloading or publishing. Source: https://www.si.edu/openaccess and https://www.si.edu/openaccess/faq.

Useful known collection leads include the Smithsonian 3D Open Access highlights for Space Shuttle Orbiter Discovery and Triceratops. These are leads, not pre-approved files: verify the exact item's CC0 status, model download, metadata and quality before use. Source: https://www.si.edu/spotlight/openaccesshighlights.

### NASA Astromaterials 3D

NASA Astromaterials 3D makes curated 3D astromaterial data available for reuse and asks users to credit the project and underlying curation work. Use for meteorites, lunar samples and other relevant specimens, not as a substitute for mineralogical specimen scans. Source: https://ares.jsc.nasa.gov/Astromaterials3D/faqs.htm.

## Asset admission record

Every candidate must have a machine-readable record containing:
- Stable asset ID and immutable source URL.
- Institution, creator/contributor, collection, specimen/object ID.
- Exact license or usage condition and the evidence URL/date used to verify it.
- Attribution text and any trademark/endorsement restrictions.
- Original file format, byte size, SHA-256 digest, capture/download date.
- Geometry statistics, units, scale calibration, coordinate frame, texture dimensions, UV status, normals, material channels and topology warnings.
- Whether the object is scanned/measured, CAD, scientifically reconstructed, procedural, or artistic.
- Any processing, decimation, retopology, remeshing, texture baking, rigging or material changes.
- Runtime LODs, collision representation, estimated GPU memory and streaming budget.
- Visual review screenshots at close, medium and atrium-wide distances.
- Reviewer decision and known limitations.

## Runtime and quality rules

- Prefer GLB/glTF for browser delivery where the asset supports it; preserve original source files separately.
- Never silently flatten a complex asset into a low-poly silhouette for final presentation.
- Keep render geometry, collision geometry and engineering/solver geometry separate.
- Use LODs and texture streaming sized for the user's RTX 4070 8 GB laptop and mobile fallback devices.
- Do not fetch arbitrary third-party assets at runtime without a reviewed source registry, integrity check, rights record and cache policy.
- No paid asset marketplaces, metered asset APIs, paid cloud rendering, or paid inference.
- If a reference asset is unavailable or rights are unclear, record the gap and use a disclosed high-quality reconstruction rather than falsely claiming a scan.

## Current state

This document records source candidates and admission policy. No NASA or Smithsonian asset has yet been downloaded, license-verified per item, integrated, or accepted into the running museum. The current WebGL scene still uses procedural geometry and is not a final visual match.
