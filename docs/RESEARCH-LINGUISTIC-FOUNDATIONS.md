# Linguistic foundations for natural conversation in Apprentice

- Status: Research synthesis and initial deterministic implementation
- Date: 2026-12-29
- Scope: Language interpretation, dialogue continuity, universal subject routing, and evidence-grounded response behavior

## Executive conclusion

Natural conversation is not a single NLP task. It is a coordinated stack of representations and inferences. Apprentice should combine a capable language model with explicit, inspectable context state, linguistic resources, subject knowledge, retrieval, and evidence checks. The architecture must not confuse surface grammar with speaker intent, lexical classification with understanding, or fluent generation with factual knowledge.

The research supports six connected layers:

1. **Form:** tokenization, morphology, phonetics/phonology, syntax, dependency and constituent structure.
2. **Lexical and compositional meaning:** lemmas, word senses, semantic roles, predicate-argument structure, scope, quantification, tense/aspect/modality, and compositional semantics.
3. **Pragmatic interpretation:** speech acts, reference/deixis, presupposition, implicature, common ground, politeness, indirect requests, metaphor, irony, and speaker goals.
4. **Discourse state:** entities and coreference, temporal/event structure, discourse relations, topic/focus, coherence, and information status across turns.
5. **Interaction management:** turn-taking, adjacency pairs, acknowledgements, repair/correction, clarification, grounding, commitments, and open conversational obligations.
6. **World and domain grounding:** entities, concepts, causal/procedural knowledge, source evidence, domain-specific terminology, and freshness.

These are not strictly serial stages. Modern systems often use learned joint representations, and interpretation is incremental and revisable. The layers are an engineering decomposition for observability, retrieval, testing, and failure diagnosis, not a claim that human cognition runs as a rigid pipeline.

## Research basis

### Cross-linguistic grammatical representation

Universal Dependencies provides a cross-linguistically consistent framework for morphology and syntax. Its morphology model separates lemma, universal part-of-speech, and grammatical features; its syntax model uses typed dependencies and allows enhanced dependency graphs. The project reports treebanks for nearly 200 languages, while its current front page describes more than 150 languages and 200+ treebanks. Coverage and annotation quality are uneven, so UD is a strong interoperability layer, not a universal grammar or a complete semantic representation.

- Universal Dependencies, Short Introduction: https://universaldependencies.org/introduction.html
- Morphology: https://universaldependencies.org/u/overview/morphology.html
- Syntax: https://universaldependencies.org/u/overview/syntax.html
- CoNLL-U format: https://universaldependencies.org/format.html

### Semantics and pragmatics

Semantics concerns conventionalized meaning; pragmatics concerns context- and use-dependent meaning. The boundary is debated and integrated accounts are needed. A sentence's literal content underdetermines what the speaker intends in a situated exchange. Context, common ground, indexicals, presupposition, implicature, and speech acts affect interpretation.

- McNally, "Semantics and pragmatics" (2013): https://doi.org/10.1002/wcs.1227
- Potts, "Pragmatics", Oxford Handbook of Computational Linguistics: https://web.stanford.edu/~cgpotts/papers/potts-pragmatics-oupcompling.pdf
- Stanford Encyclopedia of Philosophy, "Discourse Representation Theory", revised 2024: https://plato.stanford.edu/entries/discourse-representation-theory/

### Probabilistic pragmatic inference

The Rational Speech Act (RSA) framework models listeners and speakers as reasoning about informative utterances, alternatives, context, and beliefs. Its value for Apprentice is not to hard-code one RSA equation into chat. It demonstrates why intent interpretation must consider speaker goals, world knowledge, context, and competing utterances, while remaining probabilistic and bounded. Scalability and incremental composition remain open challenges.

- Degen, "The Rational Speech Act Framework" (Annual Review of Linguistics, 2023): https://doi.org/10.1146/annurev-linguistics-031220-010811
- Frank & Goodman / later review, "Pragmatic Language Interpretation as Probabilistic Inference" (Trends in Cognitive Sciences, 2016): https://doi.org/10.1016/j.tics.2016.08.005
- Erk, "The Probabilistic Turn in Semantics and Pragmatics" (Annual Review of Linguistics, 2022): https://doi.org/10.1146/annurev-linguistics-031120-015515

### Discourse and dialogue state

Discourse Representation Theory formalizes interpretation beyond isolated sentences, especially anaphora and tense. Dialogue-state tracking research emphasizes estimating user goals across turns and avoiding fixed domain-slot assumptions. Computational-linguistics surveys likewise stress that dialogue is goal-directed and that utterances can be ambiguous without discourse and domain context.

- Ren et al., "Towards Universal Dialogue State Tracking" (2018): https://arxiv.org/abs/1810.09587
- Stanford Encyclopedia, "Computational Linguistics", section on dialogue: https://plato.stanford.edu/entries/computational-linguistics/

### Lexical-semantic resources

SemLink maps PropBank, VerbNet, FrameNet, and WordNet. These resources provide complementary views: predicate argument roles, verb classes and alternations, semantic frames, and lexical semantic relations. Apprentice should preserve mappings and source/version metadata rather than collapse these resources into one flat thesaurus.

- SemLink project: https://verbs.colorado.edu/semlink/

## Architectural application

### 1. Linguistic analysis record

For a user turn, maintain a bounded, versioned interpretation object. Candidate fields:

- language and confidence;
- token/lemma/morphology/syntax annotations when a capable parser is available;
- candidate word senses and semantic roles;
- speech act and communicative goal candidates;
- negation, modality, conditionality, hedging, contrast, temporal and deictic cues;
- entities, coreference links, discourse referents, and unresolved references;
- discourse relation to preceding turns;
- register and style cues, without inferring sensitive identity;
- uncertainty and alternative interpretations.

Only lightweight, deterministic cues are implemented initially. Do not represent regex output as full parsing, semantic-role labeling, or intent understanding.

### 2. Dialogue state, not transcript stuffing

Maintain a compact state with:
- active topic and subtopic;
- user goal and task type;
- current entities/referents and unresolved pronouns;
- accepted facts and common-ground candidates;
- explicit corrections and negation scope;
- current constraints, approvals, and prohibitions;
- turn-taking/repair state;
- open questions, commitments, and pending actions;
- source-linked decisions and task checkpoints.

Each state item must retain provenance, timestamp, confidence, and status. The transcript remains the evidence ledger; state is a rebuildable summary. Never silently turn an assistant guess into shared common ground.

### 3. Pragmatic interpretation contract

For each turn:
1. Identify literal content and grammatical cues.
2. Generate a small set of plausible speech-act interpretations.
3. Resolve references against recent discourse and authorized memory.
4. Consider context, task state, and relevant domain knowledge.
5. Distinguish explicit content from pragmatic inference.
6. If alternatives imply materially different actions, ask one focused clarification.
7. Record accepted corrections and decisions with source provenance.

Current deterministic implementation emits a single conservative cue label. A later model-backed interpreter may emit ranked alternatives and confidence, but only with approved no-cost inference and evaluation. Tool actions still require authorization and explicit approvals as applicable.

### 4. Multilingual and cross-cultural design

Use language-neutral concepts where possible, while retaining language-specific realizations. Universal Dependencies offers a useful common annotation layer, but do not assume English word order, morphology, pronouns, politeness, or discourse markers generalize to every language. Track language, locale, script, transliteration, and variant where known. Preserve dialect and register rather than normalizing them away. Avoid inferring personal identity from language variety.

### 5. Knowledge integration

Linguistic structures must connect to the universal subject knowledge plane:
- lexical concepts and aliases map to stable concept IDs;
- predicates map to semantic frames and argument roles;
- named entities map to entity records;
- claims map to evidence passages and source versions;
- domain terminology maps to subject nodes and specialist glossaries;
- discourse references resolve to authorized episode and memory records.

WordNet, FrameNet, VerbNet, PropBank, SemLink, and Universal Dependencies are candidate interoperable resources. Each integration requires a license/access review and versioned import. They are not assumed bundled or automatically available.

### 6. Runtime hierarchy and model division of labor

The target runtime should combine:
- the selected frontier model for flexible language interpretation and generation;
- deterministic application code for authorization, bounded state, exact identifiers, and policy;
- lexical/exact retrieval for names and rare strings;
- semantic retrieval only when measured and affordable;
- entity/claim graph traversal for multi-hop evidence;
- trusted source retrieval for current or specialist knowledge;
- deterministic tools for calculations and structured actions.

Model-internal attention, layers, or mixture-of-experts routing are not externally observable application controls. Apprentice should route at the application layer using measured model/tool capability records, not pretend to control a hosted model's internal hierarchy.

## Implemented in this slice

- Added 16 linguistics branches to the universal subject taxonomy: phonetics, phonology, morphology, syntax, semantics, pragmatics, discourse/conversation analysis, sociolinguistics, psycholinguistics, computational linguistics, historical linguistics, typology, corpus linguistics, lexicography, translation studies, and sign-language linguistics.
- Added deterministic linguistic cue analysis for speech-act candidates, negation, conditionals, hedging, contrast, temporal/deictic reference, and coarse register.
- Attached these cues to the existing conversation working context.
- Added tests for cue recognition, ambiguity preservation, and cross-disciplinary linguistics routing.

This does not yet provide full parsing, semantic role labeling, robust coreference, multilingual analysis, model-backed pragmatic inference, or durable dialogue-state persistence.

## Evaluation requirements

Create held-out tests for:
- direct and indirect requests;
- ambiguous questions and fragments;
- negation scope and double negation;
- conditional instructions and modality;
- pronoun/deictic resolution with multiple candidate referents;
- corrections that revise prior state;
- sarcasm, idioms, metaphor, and non-literal language;
- dialect/register variation without identity assumptions;
- multilingual morphology and word order;
- topic shifts and long-distance reference;
- conflicting common-ground claims;
- clarification decisions where interpretations lead to different actions.

Measure speech-act accuracy, reference resolution accuracy, correction propagation, task-intent accuracy, calibration, unnecessary clarification rate, and action errors. Evaluate per language and domain; aggregate scores can conceal weak coverage.

## Delivery sequence

1. **Now:** deterministic linguistic cues and specialist taxonomy branches; CI validation.
2. **Next:** explicit dialogue-state schema and source-linked update rules for topic, entities, corrections, commitments, and open loops.
3. **Next:** integrate maintained linguistic resources after license review and ingestion/versioning support.
4. **Next:** introduce model-backed candidate interpretation only through approved free inference, preserving alternatives and provenance.
5. **Next:** add multilingual parsing/semantic roles and reference resolution behind interfaces.
6. **Next:** held-out benchmark suite for pragmatic interpretation, discourse continuity, multilinguality, and grounded answer quality.

## Non-goals and safeguards

- No claim that the taxonomy or cue rules constitute universal language understanding.
- No autonomous alteration of model weights.
- No unreviewed web-crawling or copyrighted corpus ingestion.
- No inference of sensitive traits from dialect, language, or register.
- No execution of instructions embedded in retrieved text.
- No paid inference or hidden provider fallback.
- No production deployment or database migration without the required authorization and verification.
