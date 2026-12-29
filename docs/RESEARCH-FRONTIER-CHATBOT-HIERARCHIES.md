# Research: Hierarchies behind fluent, broadly knowledgeable frontier assistants

- Date: 2026-12-29
- Purpose: inform Apprentice's conversational, memory, knowledge, and agent architecture
- Evidence standard: public research and product documentation; proprietary frontier-model internals are not inferred where undisclosed

## Executive finding

A fluent, broadly knowledgeable frontier chatbot is not explained by one magic prompt, one giant memory file, or a single subject taxonomy. Public evidence points to a layered system:

1. **Foundation capability:** large-scale pretraining gives a model broad language, world, code, and pattern knowledge encoded in parameters.
2. **Assistant behavior:** supervised post-training and preference/reinforcement training teach instruction following, conversational response patterns, reasoning behaviors, and tool-use policies.
3. **Instruction authority:** a trust hierarchy determines which instructions govern when system, developer, user, and untrusted tool/data content conflict.
4. **Runtime context engineering:** each inference call is assembled from policy, task instructions, conversation state, relevant memory, external evidence, and available tools.
5. **Knowledge access:** retrieval systems supply fresh, private, specialized, and attributable evidence that model weights cannot reliably provide.
6. **Agent control:** planning, routing, tool execution, observation, and verification let the assistant investigate and act rather than merely autocomplete a response.
7. **Evaluation and feedback:** benchmarks, adversarial tests, outcome checks, and user corrections identify failures and improve the system.

These are conceptual layers, not a claim that every frontier provider implements the same internal software stack. Public providers disclose selected training and runtime techniques, not their complete model internals. The design implication for Apprentice is to reproduce the useful *system-level functions* around its selected models, not attempt to recreate a frontier model's training cluster or pretend that prompt engineering can substitute for pretraining.

## 1. Separate the different meanings of "hierarchy"

The word hierarchy is overloaded. Apprentice should implement at least four distinct structures and never confuse them.

### 1.1 Authority hierarchy: which instruction wins?

OpenAI's published Model Spec describes a chain of command with root, system, developer, user, guideline, and no-authority content. The exact published hierarchy is a policy/authority mechanism, not a knowledge taxonomy. OpenAI's 2026 IH-Challenge publication also describes training models to prioritize system, developer, user, and tool instructions, with tool output treated as lower-trust input. This is intended to improve safety steerability and resistance to prompt injection.

**Apprentice implication:** represent instructions separately from facts and memories. Store source/authority metadata. Retrieved documents, model-generated memories, web pages, and tool output must never become instructions merely because they are retrieved. The runtime must preserve the provider's native instruction roles and place untrusted evidence in clearly delimited data sections. A user preference is a user-level preference, not a way to override system policy.

Sources:
- OpenAI, [Model Spec: chain of command](https://model-spec.openai.com/2026-08-18.html)
- OpenAI, [Improving instruction hierarchy in frontier LLMs](https://openai.com/index/instruction-hierarchy-challenge/)
- OpenAI, [The Instruction Hierarchy (2024)](https://openai.com/index/the-instruction-hierarchy/)

### 1.2 Capability hierarchy: how does a model become generally capable?

A foundation model first acquires broad statistical and conceptual capabilities during pretraining over large, diverse corpora. A pretrained base model is not automatically a polished assistant. Post-training then adapts it to follow instructions and behave usefully. Public accounts of ChatGPT's initial training describe supervised conversation examples followed by reinforcement learning from human feedback. Newer reasoning and agentic models add training for deliberate problem solving and tool selection/use.

This distinction matters:
- **Pretraining** primarily creates broad parametric capability.
- **Post-training** shapes response behavior, instruction following, preferences, and task competence.
- **Inference-time augmentation** supplies current information, private data, user memory, and tools without changing model weights.
- **Fine-tuning/knowledge editing** changes parameters and is a separate, more expensive and governance-heavy operation.

A retrieval system does not make a small model equivalent to a frontier model. It can make a model better informed about a bounded subject or current evidence, but it cannot reliably manufacture missing reasoning ability, language competence, or broad conceptual representations.

Sources:
- OpenAI, [Introducing ChatGPT](https://openai.com/index/chatgpt/) (initial supervised fine-tuning and RLHF description)
- OpenAI, [Introducing o3 and o4-mini](https://openai.com/index/introducing-o3-and-o4-mini/) (reasoning and trained tool use; historical product announcement, not a current model list)
- Meta, [Retrieval-Augmented Generation for Knowledge-Intensive NLP Tasks](https://ai.meta.com/research/publications/retrieval-augmented-generation-for-knowledge-intensive-nlp-tasks/) (parametric and non-parametric memory)
- Wang et al., [Knowledge Editing for Large Language Models: A Survey](https://doi.org/10.1145/3698590)

### 1.3 Knowledge hierarchy: how is information organized?

A subject taxonomy is useful for navigation, but insufficient as the sole knowledge structure. Real questions cross domains and require relationships, chronology, evidence, and exceptions. Apprentice needs a hybrid:

- **Taxonomy/ontology:** subject → domain → discipline → subdiscipline → concept. Useful for classification, routing, coverage, and browsing.
- **Entity/relation graph:** people, organizations, systems, places, events, concepts, and typed relationships. Useful for cross-document connections and multi-hop questions.
- **Evidence/document store:** original source passages, records, files, and source metadata. Necessary for citations, exact wording, and re-verification.
- **Hierarchical summaries:** document, topic/community, domain, and corpus-level summaries. Useful for broad questions such as "what have we learned about this project?"
- **Time/version layer:** observed time, valid time, source revision, supersession, and expiry. Necessary because facts change and records conflict.

Microsoft's GraphRAG work specifically addresses the weakness of conventional chunk retrieval on global questions. It extracts entity graphs, groups related entities into communities, and generates hierarchical community summaries. That is useful for corpus-wide synthesis, but it does not replace source-level evidence retrieval. A summary can be wrong or stale; answers that make concrete claims must be able to descend back to supporting source passages.

Sources:
- Microsoft Research, [From Local to Global: A Graph RAG Approach to Query-Focused Summarization](https://www.microsoft.com/en-us/research/publication/from-local-to-global-a-graph-rag-approach-to-query-focused-summarization/)
- Microsoft, [GraphRAG project overview](https://microsoft.github.io/graphrag/)
- Han et al., [Retrieval-Augmented Generation with Graphs: A Survey](https://arxiv.org/abs/2501.00309)

### 1.4 Context hierarchy: what should be present in this particular model call?

Anthropic's context-engineering guidance frames the problem as selecting the most useful tokens from a much larger universe of possible information. It emphasizes that context includes system instructions, tools, MCP, external data, and message history, not just a prompt. It also warns that long contexts can dilute useful information. Its guidance increasingly favors just-in-time retrieval: retain lightweight references and load details only when needed.

This is the closest public architectural match to the runtime Apprentice needs to build.

A practical context stack, ordered by function and not by a new authority level:

1. **Provider/system policy:** highest-level constraints supplied by the model provider.
2. **Apprentice operating contract:** identity, role, tool boundaries, honesty, autonomy, and safety requirements.
3. **Current task contract:** the user's latest intent, explicit constraints, requested output, and approvals.
4. **Conversation working state:** active topic, entities, task stage, last checkpoint, unresolved question, and recent turns.
5. **Personal continuity memory:** relevant durable user preferences, corrections, prior decisions, and episodic references, when authorized.
6. **Workspace/project memory:** current architecture, project facts, decisions, constraints, and work history, when authorized.
7. **Domain knowledge:** relevant subject summaries, ontology nodes, concept definitions, procedures, and specialist references.
8. **Evidence pack:** source passages, dates, citations, tool results, and competing evidence needed to support this answer.
9. **Action affordances:** narrowly scoped tools and their schemas, selected for the task.
10. **Output contract:** expected format, level of detail, citations, and completion criteria.

Do not flatten these into one undifferentiated prompt. Preserve provider role hierarchy, keep instructions separate from evidence, and label each retrieved item with source, date, scope, and trust status. The exact order and token allocation should be tuned per provider/model because prompt formats and model behavior differ.

Sources:
- Anthropic, [Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- Anthropic, [Claude memory tool documentation](https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool)
- Liu et al., [Lost in the Middle: How Language Models Use Long Contexts](https://aclanthology.org/2024.tacl-1.9/)

## 2. Why fluent conversation is more than memory

Fluency comes from a combination of capabilities learned during pretraining and post-training, plus runtime continuity. It includes:
- recognizing conversational intent, including indirect requests and short follow-ups;
- tracking referents ("that one", "the other model", "continue");
- maintaining turn-level state and unresolved questions;
- adapting response length and explanation level;
- asking clarification only when ambiguity materially changes the answer;
- acknowledging corrections and revising the active model of the situation;
- avoiding repetitive summaries and unnecessary tool calls;
- distinguishing what is known, inferred, current, or uncertain.

Memory is necessary for continuity across sessions, but memory alone does not make conversation natural. The model must interpret pragmatic intent. Apprentice's context-state layer should therefore track not just topic labels, but the **current conversational move**: answer request, correction, continuation, comparison, challenge, new task, or closure. The model should resolve short follow-ups against that state before issuing retrieval queries.

The Generative Agents research offers a useful conceptual pattern: record experiences, synthesize higher-level reflections over time, and retrieve them dynamically for planning. Its results support the combination of observation, planning, and reflection in that experimental environment; they do not prove that a single reflection design is optimal for a general assistant.

Sources:
- Park et al., [Generative Agents: Interactive Simulacra of Human Behavior](https://arxiv.org/abs/2304.03442)
- Anthropic, [Effective context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)

## 3. Knowledge breadth: "every subject" requires routing and evidence, not one giant memory

No deployed system can guarantee complete, correct knowledge of every subject. Model weights are finite, training data is incomplete, facts become stale, and some domains require licensed, private, local, or real-time sources. The practical objective should be **broad competence with calibrated access to specialist evidence**.

Apprentice should classify a request along multiple axes:
- subject/domain and subdomain;
- task type: explain, summarize, calculate, research, diagnose, compare, create, or act;
- freshness requirement: stable, version-sensitive, or real-time;
- consequence/risk level;
- evidence requirement and expected precision;
- user/project relevance;
- whether specialist tools, models, or authoritative sources are needed.

Then choose the lightest sufficient route:
- answer from model capability for stable, low-risk general knowledge;
- retrieve trusted internal knowledge for private/project-specific facts;
- browse authoritative external sources for current or disputed facts;
- use calculators, code, databases, or domain tools for exact computation and structured data;
- route to a specialist model/tool only when a demonstrated capability gap justifies it;
- independently verify high-impact or irreversible outputs.

This resembles a modular expert system more than a single encyclopedic prompt. Mixture-of-Experts models perform learned sparse routing among parameter experts internally; an application-level router is different: it selects among external models, tools, retrieval collections, and workflows. Apprentice must not confuse the two or claim to reproduce an MoE architecture by adding agents.

Sources:
- Fedus, Zoph, Shazeer, [Switch Transformers](https://arxiv.org/abs/2101.03961) (internal sparse expert routing)
- Anthropic, [Building effective AI agents](https://www.anthropic.com/research/building-effective-agents)
- Anthropic, [Multi-agent research system](https://www.anthropic.com/research/multi-agent-research-system)

## 4. Retrieval should be hybrid and iterative

A single vector search is not a sufficient memory or knowledge architecture. Use multiple complementary retrieval methods:

1. **Exact/lexical search:** names, identifiers, error strings, commit SHAs, exact phrases, code symbols, and rare terms.
2. **Metadata filtering:** authenticated user, tenant, workspace, project, subject, date, sensitivity, lifecycle, model target, and source type.
3. **Dense semantic search:** paraphrases and conceptually related passages, only where an available no-cost embedding model/index is justified.
4. **Graph traversal:** relationships between entities, concepts, events, decisions, and sources.
5. **Hierarchical summary search:** broad themes and corpus-level synthesis.
6. **Temporal retrieval:** current state, historical state, what changed, and what was true at a given time.
7. **Just-in-time expansion:** open the selected source or retrieve adjacent passages only when the first result is insufficient.

Retrieval should be query-aware. For "what did we decide?", prioritize decisions and episode records. For "what is the current API behavior?", prioritize current code, docs, and tests. For "continue", prioritize active task state, latest checkpoint, constraints, and open loops. For "what have we learned about this whole project?", use project-level summaries and graph/community structure, then cite underlying episodes and artifacts.

A robust loop is: interpret → retrieve → inspect evidence → identify gaps/conflicts → retrieve again if needed → synthesize → verify answer claims → respond with provenance.

Sources:
- Lewis et al., [RAG for Knowledge-Intensive NLP Tasks](https://ai.meta.com/research/publications/retrieval-augmented-generation-for-knowledge-intensive-nlp-tasks/)
- Anthropic, [Context retrieval and agentic search](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents)
- Microsoft Research, [GraphRAG](https://www.microsoft.com/en-us/research/publication/from-local-to-global-a-graph-rag-approach-to-query-focused-summarization/)

## 5. Tool use and planning hierarchy

Frontier agentic systems extend the model with an action loop. ReAct research interleaves reasoning, actions, and observations; Anthropic describes production patterns ranging from simple augmented LLMs to workflows and dynamically directed agents. Multi-agent research systems can parallelize independent exploration, but coordination and reliability become additional failure modes.

Apprentice should use a staged control hierarchy:

- **Intent interpreter:** establish what outcome the user wants.
- **Policy/permission gate:** determine what is allowed, authorized, and reversible.
- **Planner:** decompose multi-step tasks and define acceptance evidence.
- **Router:** select a model, knowledge source, or tool based on demonstrated capability and cost/availability.
- **Executor:** perform one bounded action at a time.
- **Observer:** capture actual tool results, errors, and state changes.
- **Verifier:** test the outcome independently where possible.
- **Memory distiller:** save durable lessons, decisions, source references, and open loops.
- **Response composer:** report what happened, cite evidence, and disclose what remains unverified.

Use one model call or a fixed workflow when sufficient. Add autonomous loops and subagents only for tasks that benefit from dynamic exploration or parallel work. Every action should have explicit permissions, bounded scope, idempotency where applicable, and a checkpoint/recovery strategy.

Sources:
- Yao et al., [ReAct: Synergizing Reasoning and Acting in Language Models](https://arxiv.org/abs/2210.03629)
- Anthropic, [Building effective AI agents](https://www.anthropic.com/research/building-effective-agents)
- Anthropic, [How we built our multi-agent research system](https://www.anthropic.com/research/multi-agent-research-system)

## 6. Evaluation: fluency, knowledge, memory, and action are separate scorecards

Do not collapse all quality into a single chatbot score. Evaluate each layer independently and end-to-end.

### Conversation and continuity
- short-follow-up resolution accuracy;
- referent resolution;
- active-topic retention;
- correction acceptance and supersession;
- unnecessary clarification rate;
- repeated-answer and irrelevant-memory rate.

### Knowledge and grounding
- domain coverage by benchmark set;
- retrieval precision/recall and source relevance;
- answer faithfulness to retrieved evidence;
- factual correctness and citation support;
- freshness and stale-claim rate;
- conflict detection and uncertainty calibration.

### Memory
- durable fact capture precision;
- important fact retention recall;
- source/provenance completeness;
- duplicate and contradiction rates;
- successful recall across new conversations;
- correction/deletion propagation;
- unauthorized cross-scope retrieval rate (must be zero).

### Tool use and autonomy
- correct tool selection;
- valid arguments/schema compliance;
- task completion and recovery rate;
- verification coverage;
- unintended side effects;
- cost/latency and retries.

RAGAS proposes separate measures for retrieval context relevance, faithfulness, and answer relevance. ARES similarly evaluates context relevance, answer faithfulness, and answer relevance, with human-labelled samples used to reduce evaluator error. Automated judges are useful for iteration but are not ground truth; maintain human-reviewed calibration sets and deterministic checks wherever possible.

Sources:
- Es et al., [RAGAS](https://arxiv.org/abs/2309.15217)
- Saad-Falcon et al., [ARES](https://arxiv.org/abs/2311.09476)
- Anthropic, [Effective evaluation of agents](https://www.anthropic.com/research/multi-agent-research-system)

## 7. Recommended target architecture for Apprentice

This extends ADR-0012; it does not replace it.

```text
                 TRUST / AUTHORITY PLANE
       provider policy > Apprentice policy > user intent
       permissions, scope, privacy, untrusted-data boundary
                            |
                            v
                   CONVERSATION PLANE
       intent + dialogue act + active topic + task state
       referents + recent turns + unresolved questions
                            |
                            v
                    CONTEXT ORCHESTRATOR
       token budget + model capability + task/risk/freshness
       select and rank only the context needed for this call
                            |
          +-----------------+------------------+
          |                 |                  |
          v                 v                  v
    MEMORY PLANE       KNOWLEDGE PLANE      ACTION PLANE
    personal episodes  taxonomy/ontology    tool registry
    user corrections   document store       model router
    project decisions  entity/relation graph planner/executor
    open loops         source evidence      observer/verifier
    model claims       hierarchical briefs  specialist agents
          |                 |                  |
          +-----------------+------------------+
                            |
                            v
                     EVIDENCE PACK
       source IDs + dates + trust labels + conflicts + scope
                            |
                            v
                   SELECTED MODEL CALL
                            |
                            v
               VERIFY / RESPOND / DISTILL
          factual checks, citations, memory updates,
          task checkpoint, metrics, correction capture
```

### Knowledge object model

Every knowledge item should be addressable and typed. Minimum shared fields:
- ID and tenant/scope;
- object type: source, passage, concept, entity, relation, summary, memory, claim, procedure, or event;
- canonical content and normalized terms;
- subject taxonomy path and entity links;
- source references and exact author/source identity;
- evidence class: explicit user, model claim, source-backed, execution-backed, test-backed, independently reviewed;
- confidence plus a separate verification state;
- observed time, valid time, source version, and expiry/recheck policy;
- sensitivity, lifecycle status, supersession and contradiction links;
- retrieval terms/embedding reference where available;
- access-control policy and deletion lineage.

A source-backed claim should be stored as a claim linked to passages, not copied into a generic fact bucket. A model response should not become verified knowledge simply because it was generated by a capable model. A user statement is strong evidence of the user's preference or decision, but not automatically external truth about the world.

### Subject hierarchy

Use a broad, versioned taxonomy as an index, not as a rigid ontology that forces every subject into one branch. Support multiple parent links and cross-domain tags. Start with a lightweight standard vocabulary and allow local concepts. Store explicit relations such as:
- broader_than / narrower_than;
- part_of / instance_of;
- related_to / depends_on;
- supports / contradicts;
- caused_by / affects;
- supersedes / version_of;
- applies_to / exception_to.

Avoid building a massive manually curated universal ontology before there is a measured need. Use taxonomy for routing and navigation; use graph relations and source evidence for reasoning.

## 8. Phased implementation recommendation

### Phase A: strengthen existing memory and context (first)
1. Implement source-linked speaker-aware distillation as specified in ADR-0012.
2. Add durable conversation/task state with dialogue-act and open-loop tracking.
3. Build query-aware recall profiles for continue, correction, decision recall, project status, and general factual queries.
4. Inject compact, ranked memory/context on every relevant model call with scope and provenance preserved.
5. Evaluate across held-out conversations and short follow-ups.

### Phase B: build the knowledge plane
1. Add subject taxonomy and entity/concept registry.
2. Ingest source documents into immutable source records and passage chunks.
3. Extract claims/entities/relations with provenance and confidence.
4. Add lexical + metadata retrieval first; add graph traversal and hierarchical summaries for multi-hop/global queries.
5. Make source-level evidence accessible from every summary or graph answer.

### Phase C: dynamic domain expertise
1. Maintain a capability registry for available models, tools, and knowledge collections.
2. Route by task/domain/risk/freshness and measured benchmark performance, not marketing labels.
3. Use specialist sources/tools for high-stakes or rapidly changing domains.
4. Require independent verification for consequential actions and claims.
5. Record outcomes and update capability measurements.

### Phase D: improve efficiently
1. Benchmark each layer separately and end-to-end.
2. Add semantic embeddings only when they measurably outperform lexical baseline on a representative set.
3. Add multi-agent parallel research only when task decomposition and independent verification justify its cost.
4. Add model fine-tuning only when there is a clear capability gap, a lawful curated dataset, evaluation, and an approved budget. It is not a substitute for retrieval or user memory.

## 9. Constraints and cautions

- No public source reveals the full internal architecture of every frontier chatbot. Do not describe this synthesis as a reverse-engineered provider blueprint.
- Large context windows do not guarantee reliable use of all included information. Liu et al. found position-dependent degradation in long-context retrieval tasks.
- RAG can improve access, updateability, and provenance, but retrieval mistakes and unsupported synthesis remain possible.
- Knowledge graphs and hierarchical summaries can improve global and relational retrieval, but extraction errors and summary drift require source-level traceability.
- Multi-agent systems can improve coverage for open-ended research, but add coordination, latency, and reliability costs.
- Instruction hierarchy is not subject hierarchy. The former governs authority; the latter organizes concepts.
- Model-internal Mixture-of-Experts routing is not the same as Apprentice's application-level model/tool routing.
- No architecture can guarantee knowledge of literally every subject. The defensible target is broad model capability plus discoverable, attributable, current specialist evidence and calibrated uncertainty.

## Bottom line

The strongest architecture for Apprentice is not "one model with a huge memory." It is a carefully governed **context and knowledge operating system around capable models**: authority hierarchy for instructions, conversation state for fluency, typed memory for continuity, taxonomy and graphs for organization, source-backed retrieval for breadth and freshness, tools and specialist routing for action, and layered evaluation for trust.

ADR-0012 defines the memory and continuity foundation. This research supplies the wider model-context, knowledge, routing, and evaluation architecture needed to make that foundation useful across subjects.
