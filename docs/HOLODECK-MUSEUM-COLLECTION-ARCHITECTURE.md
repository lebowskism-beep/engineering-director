# Universal Museum Collection and Knowledge Architecture

**Status:** Architecture contract. The initial TypeScript taxonomy is a navigation scaffold only. It is not a populated collection catalogue, and its entries remain planned until separately admitted.

## 1. Design goals

The collection system must scale from a single specimen or archival document to a multi-gallery exhibition, research collection, living heritage program or reproducible interactive experiment. It must support tangible objects, intangible heritage, digital-native works, scientific datasets, places, buildings, organisms, artworks, oral histories, performances, reconstructions and simulations without forcing them into one simplistic record shape.

The museum's public catalogue, 3D scenes, research tools, learning layers and accessible 2D experiences must resolve to stable records and stable identifiers. A visitor must be able to reach the same underlying item through a gallery, map, search, curated tour, subject taxonomy, source citation or accessible text directory.

## 2. Core entity model

Use stable opaque IDs. Never use a title, URL, display label or array index as a persistent identity.

- **Collection area:** broad discipline or subject domain. Taxonomy labels organize discovery, not institutional completeness.
- **Collection:** curated group of records with scope, collecting policy, dates, geographic/cultural coverage, rights, curator and lifecycle.
- **Object / item:** an individual physical, digital, intangible or data object. May have multiple names, languages, creators, cultures, dates, materials, dimensions, locations, identifiers and related objects.
- **Person / organization / community:** creator, collector, researcher, source community, institution, publisher, conservator, contributor or rights holder. Represent roles and attribution explicitly; do not collapse culturally distinct roles into one generic author.
- **Place:** geographic, archaeological, cultural, ecological or built place with coordinate reference, location precision policy and sensitive-location controls.
- **Exhibition:** time-bounded or permanent curatorial narrative with selected objects, interpretation, layout, rights and review history.
- **Gallery / room / route:** spatial nodes with accessible alternatives, physical/virtual navigation constraints and exhibit anchors.
- **Exhibit:** visitor-facing interpretive experience tied to one or more collection items, claims, sources and optional interactions.
- **Interpretation / claim:** a versioned assertion, description, attribution, date, measurement or curatorial interpretation, each linked to evidence and author/reviewer.
- **Source / evidence record:** a primary source, publication, archival record, dataset, institutional catalogue, interview, scan, image, measurement or other supporting evidence.
- **Asset:** image, audio, video, 3D mesh, point cloud, CAD/BIM model, texture, animation, transcript, diagram or downloadable dataset, with rights and technical metadata.
- **Experiment / simulation:** reproducible activity with model, solver, inputs, units, coordinate frame, data, run configuration, result, validation and uncertainty.
- **Learning resource:** explanation, glossary, transcript, worksheet, lesson plan, guided activity or advanced reference, connected to the same canonical records.
- **Event / program:** lecture, performance, workshop, tour, screening, community gathering or public program with accessible delivery details.
- **Rights and access policy:** permitted uses, attribution, restrictions, territory, duration, consent, embargo and community conditions.
- **Conservation record:** condition, treatment, handling, imaging, environmental requirements and change history.
- **Translation:** locale-specific text, translator/reviewer, translation method, status, version and known limitations.

## 3. Required object record fields

Every published item must have:
- Stable ID and record version.
- Preferred title, alternative titles, language and original script where relevant.
- Object type and collection membership.
- Concise public description and scholarly description where appropriate.
- Creator, maker, author, culture, community, institution or organism attribution with role and confidence.
- Creation/formation date or range, date convention and uncertainty.
- Geographic/cultural origin and location precision policy.
- Materials, technique, dimensions and units where relevant.
- Current custodian, collection history and provenance events.
- Rights, license, attribution, restrictions and consent basis.
- Source/evidence links for material claims.
- Physical condition and conservation information where relevant and safe to publish.
- Related objects, people, places, events, themes and exhibitions.
- Available digital assets with file format, resolution, dimensions, color profile, capture method, scale, processing history, checksums and rights.
- Accessibility equivalents: alt text, extended description, captions, transcript, audio description, tactile/structural description, language and reading-level variants as applicable.
- Cultural sensitivity and visitor content notes where needed.
- Curatorial author/reviewer, approval state, review date and change history.

Fields may be marked not applicable with a reason. Missing information must be explicit; do not fabricate a creator, date, provenance, dimensions, source or rights status.

## 4. Provenance, evidence and interpretation

Keep distinct layers:
1. **Observed/source data:** what the source or object record actually states.
2. **Evidence assessment:** authenticity, source quality, corroboration, dating, measurement and known uncertainty.
3. **Interpretation:** curatorial or scholarly explanation, attributed to a named role and version.
4. **Public presentation:** the visitor-facing explanation, with reading level and language metadata.
5. **Generated or reconstructed material:** clearly labeled as reconstruction, simulation, synthesis or artistic interpretation.

A claim may cite multiple sources and conflicting evidence. Preserve disagreement, confidence and historical revision. Never turn a contested interpretation into a fact by removing its caveat in a simplified learning layer.

For digitized objects and 3D scans, record the source institution, object identifier, capture method, capture date, scale calibration, coordinate reference, processing steps, mesh/texture quality, rights and attribution. A scan is not automatically an authentic original, and a photogrammetric model is not automatically survey-grade.

## 5. Rights, cultural stewardship and consent

Rights are asset-specific and use-specific. A public webpage does not imply permission to download, redistribute, transform, train on, or embed its media. Record license text/version, source URL, required attribution, derivative permissions, commercial restrictions, expiry, territory and takedown contact where known.

For Indigenous and community-held heritage, sacred or restricted material, oral histories and sensitive locations:
- Record consent and community protocols.
- Respect restrictions on viewing, reproduction, translation, geolocation and reuse.
- Provide community attribution and appropriate governance.
- Support correction, removal, repatriation and access review workflows.
- Do not reveal precise archaeological, ecological or culturally sensitive locations when that could cause harm.
- Do not treat digitization as a transfer of ownership or consent.

## 6. Accessibility content contract

Every published exhibit must declare its modalities and alternatives. For essential information, provide an equivalent route that does not require 3D rendering, color discrimination, sound, hover, precise gesture, rapid timing or high-end hardware.

At minimum, authors must provide:
- Plain-language summary and full description.
- Structured headings and meaningful reading order.
- Alt text for meaningful images and extended descriptions for complex visualizations.
- Keyboard-operable interactions and visible focus order.
- Captions and transcripts for audio/video; audio description for visually significant media.
- Text and tabular equivalents for charts, maps, 3D models and measurements.
- Motion/sensory notes and reduced-motion alternative.
- Locale and translation status.
- Age/content notes where appropriate.
- An explicit statement of any remaining access barrier and workaround.

Accessibility metadata must be validated before an exhibit can be published. Empty alt text is permitted only for genuinely decorative assets.

## 7. Search and knowledge graph

Search must work across title, alternative names, creator, culture, date, place, subject, material, object type, source, language and related concepts. Support multilingual synonyms, transliteration, historical names and misspellings without erasing original naming.

The knowledge graph connects items, people, communities, places, periods, materials, techniques, claims, sources, exhibitions, experiments and learning resources. Graph edges must be typed, sourced and versioned. Avoid unsourced inferred connections being presented as established relationships.

Search filters must be usable with keyboard and screen readers. Provide stable URLs, human-readable citations and exportable records where rights allow.

## 8. Publication lifecycle

Use explicit states:
- **planned:** taxonomy or roadmap entry only.
- **draft:** content authored but not reviewed.
- **review:** curatorial, rights, source and accessibility checks in progress.
- **preview:** usable in a controlled preview, not represented as public/live.
- **published:** all mandatory acceptance gates passed.
- **withdrawn:** hidden from ordinary discovery while preserving audit history and correction reason.
- **retired:** no longer actively presented, but archival record and redirects remain where appropriate.

Publication gates include:
1. Curatorial completeness and domain review.
2. Claim-level evidence and provenance.
3. Rights and cultural consent.
4. Accessibility alternatives and user task tests.
5. Language/translation disclosure.
6. Technical performance, security and device coverage.
7. Stable identifiers, citations, version and rollback.
8. Visitor-facing status and known limitations.

## 9. Collection and exhibit quality

A collection area is not complete because it has a label or count. A published collection must have coherent scope, representative and responsibly selected material, meaningful interpretive context, credible sources, multiple perspectives where appropriate, accessible presentation and a maintenance owner.

A published exhibit must answer:
- What is the visitor looking at or doing?
- Why is it significant?
- What is known, uncertain or disputed?
- Who created, collected, interpreted or cares for it?
- Where did it come from and what rights govern it?
- How can visitors explore it through different modalities?
- What sources support the claims?
- When was the content last reviewed?

## 10. Governance and freshness

- Assign collection stewards and domain reviewers.
- Monitor source changes, broken links, rights expiry, retractions and corrections.
- Preserve immutable publication versions and reversible updates.
- Record every automated update with source, diff, validation and publication authority.
- Automatically publish only low-risk metadata updates that meet a reviewed policy. Route interpretive, contested, sensitive, rights-affecting and high-impact changes to human review.
- Expose last verified date and stale status for time-sensitive records.
- Do not allow an AI agent to fabricate provenance, community consent, expert approval or source verification.

## 11. Acceptance

The architecture is accepted only when a representative published item can be found from multiple entry points, opened in 3D and 2D, read with assistive technology, cited, checked for rights/provenance, translated with status disclosure, versioned, corrected and withdrawn without losing its audit trail.

A schema or mock record alone does not satisfy acceptance. Demonstrate the complete workflow with real rights-cleared content and observed visitor testing.
