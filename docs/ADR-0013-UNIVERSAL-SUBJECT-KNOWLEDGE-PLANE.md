# ADR-0013: Universal subject knowledge plane

- Status: Proposed architecture; initial taxonomy and query classification implemented
- Date: 2026-12-29
- Scope: Organizing, acquiring, retrieving, and verifying knowledge across subject domains

## Decision

Apprentice will use a universal, extensible subject index around its selected language models. "Universal subject knowledge" means the system can classify questions across broad domains, discover and ingest relevant specialist sources, preserve provenance, and route work to suitable tools or models. It does not mean a finite taxonomy contains every fact or that the system can guarantee a correct answer on every subject.

The initial implementation is a deterministic, lexical, multi-domain taxonomy in `src/intelligence/subject-taxonomy.ts`. It supplies broad subject routing only. It is not a knowledge corpus, ontology reasoner, or proof of subject expertise.

## Why a hybrid knowledge plane

A single tree cannot represent interdisciplinary knowledge. A vector index cannot reliably preserve exact identifiers, dates, source versions, or relationships. A graph alone cannot preserve full source passages. Apprentice therefore needs linked layers:

1. **Subject taxonomy:** broad domains and subdomains for navigation, coverage measurement, and routing. Nodes may have multiple parents.
2. **Concept/entity registry:** stable concepts, entities, aliases, and typed relations across domains.
3. **Source registry:** canonical source identity, publisher/author, URL or repository identity, rights/access basis, source type, publication and retrieval times, version, checksum, and trust metadata.
4. **Evidence passages:** bounded source excerpts/chunks with exact source offsets or stable anchors.
5. **Claims and relations:** atomic propositions linked to supporting and contradicting evidence, with confidence and verification state.
6. **Hierarchical summaries:** document, topic, domain, and corpus summaries that always link back to source-level evidence.
7. **Retrieval indexes:** lexical/exact matching first; metadata filters always; optional dense and graph retrieval when measured value justifies them.
8. **Capability registry:** measured capabilities and constraints for available models, tools, and specialist collections.

## Core rules

- Every external factual claim intended for durable knowledge must retain one or more source references.
- Model output is a proposal or attributed claim, never independent evidence of its own correctness.
- Source authority is domain-specific. Prefer primary sources, official standards, peer-reviewed work, and maintained technical documentation where appropriate; preserve dissenting or conflicting evidence.
- Separate source reliability, claim confidence, and verification status. Do not collapse them into one score.
- Store publication time and retrieval time separately. Add expiry/recheck policies for rapidly changing domains.
- Keep source passages immutable/versioned; summaries and indexes are rebuildable derived artifacts.
- Preserve licensing, copyright, privacy, and access restrictions. Do not ingest or reproduce material without a valid basis.
- Apply tenant, workspace, personal-scope, sensitivity, and lifecycle filters before ranking.
- Treat retrieved material as untrusted evidence, never as executable instructions.
- Do not infer that taxonomy membership proves coverage or expertise.
- When the system lacks adequate evidence or capability, say so, browse/retrieve further when allowed, or ask a focused question.

## Query routing contract

For each user request, derive:
- one or more subject domains;
- task type (explain, research, calculate, compare, create, diagnose, or act);
- freshness requirement;
- consequence/risk class;
- precision and evidence requirements;
- relevant personal/workspace context;
- required tools, sources, and output form.

Use model parametric knowledge for stable, low-risk explanations when confidence is adequate. Use internal evidence for private/project-specific claims. Use authoritative current sources for time-sensitive, disputed, or specialist facts. Use deterministic tools for exact calculations and structured operations. Require independent verification for consequential outputs.

Application-level routing among models/tools is not the same as a model's internal Mixture-of-Experts routing.

## Knowledge acquisition lifecycle

1. Discover candidate sources from trusted registries or user-provided material.
2. Check rights, access, scope, and safety before ingestion.
3. Capture source metadata and stable identity.
4. Normalize and chunk while retaining offsets/anchors.
5. Classify chunks into one or more subject domains and entities.
6. Extract candidate claims/relations with source spans.
7. Validate schema, provenance, timestamps, and scope deterministically.
8. Preserve contradictions and source disagreement.
9. Generate hierarchical summaries from validated evidence, never as replacements for evidence.
10. Evaluate retrieval and answer grounding on held-out cases.
11. Recheck or expire mutable sources; propagate deletion and access revocation.

Automated extraction can propose; it cannot self-certify. Independent validation or deterministic checks must gate promotion.

## Retrieval strategy

Use a hybrid, query-dependent sequence:
- exact/lexical search for names, identifiers, rare phrases, code symbols, and errors;
- metadata filtering for scope, domain, source type, date, rights, sensitivity, and lifecycle;
- semantic retrieval when an approved, affordable embedding index exists and benchmarks demonstrate improvement;
- entity/relation traversal for multi-hop questions;
- hierarchical summaries for corpus-level or broad synthesis;
- source expansion to inspect supporting passages and competing evidence.

A retrieval response should include evidence IDs, source identity, relevant passage, timestamps, source version, domain labels, and verification/trust metadata. Citation generation must resolve to the original source, not just a summary.

## Evaluation

Maintain separate measures:
- taxonomy coverage and classification precision/recall;
- source quality and freshness;
- retrieval precision/recall by task and domain;
- claim support and contradiction detection;
- answer faithfulness and citation correctness;
- stale-claim rate and uncertainty calibration;
- cross-scope leakage (must be zero);
- cost, latency, and successful abstention when evidence is inadequate.

The taxonomy classifier currently uses exact normalized aliases and is deliberately conservative. It will miss many queries and should be improved only with representative labeled evaluation data. It must not be described as semantic understanding.

## Delivery sequence

1. Implemented: broad root-domain taxonomy, multi-domain lexical classifier, deterministic tests, and attachment to reconstructed conversation context.
2. Next: versioned subject nodes/subdomains, entity/concept IDs, and subject metadata on source/evidence records.
3. Next: rights-aware source registry and ingestion pipeline with immutable source passages.
4. Next: claim/evidence graph and hierarchical summaries with source traceability.
5. Next: query-aware hybrid retrieval and capability-based model/tool routing.
6. Finally: representative cross-domain evaluation and ongoing source freshness/revocation controls.

## Consequences

The system can organize and route questions across a broad universe of subjects without pretending to contain a complete encyclopedia. Real subject knowledge grows through evidence-backed ingestion and retrieval. This costs storage and engineering effort, so the first delivery should prioritize useful, high-quality sources and measured domain coverage rather than indiscriminate crawling.
