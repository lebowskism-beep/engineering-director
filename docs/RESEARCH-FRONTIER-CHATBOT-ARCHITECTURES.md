# Frontier chatbot architecture patterns and Apprentice implementation plan

**Status:** Public-source research synthesis and engineering application  
**Date:** 2026-12-29  
**Scope:** OpenAI, Anthropic, Google, and Microsoft public technical documentation and research. This describes documented product/API patterns, not confidential internal model architectures.

## Executive finding

Frontier chatbots are not simply a model plus a long prompt. Their public developer architectures converge on a surrounding system that manages durable conversation state, curated context, tools, retrieval, external grounding, safety boundaries, and evaluation.

The strongest transferable pattern is **context engineering**: select and maintain the smallest high-signal context that supports the current task, while keeping the full evidence and durable state outside the model's finite context window.

Apprentice should implement this as an explicit application architecture, not attempt to reproduce proprietary model internals. It should remain model-provider neutral and work within the existing $0 constraint.

## 1. OpenAI: stateful conversation objects, tool loops, retrieval, and prompt caching

OpenAI's Responses API supports multi-turn interactions and tool use, while its Conversations API stores messages, tool calls, tool outputs, and other items in a durable conversation object that can be continued across sessions, devices, or jobs. The API documentation also describes managing context-window limits and compaction.

Function calling is an application-controlled loop: send tools, receive a structured tool request, validate and execute it in the application, return the result, and continue generation. OpenAI recommends limits on tool calls and deadlines. Large tool inventories can use deferred tool search rather than exposing every schema on every turn.

Prompt caching reuses unchanged prompt prefixes to reduce repeated processing, latency, and input cost. This is a transport/runtime optimization, not persistent semantic memory.

Sources:
- https://developers.openai.com/api/docs/guides/conversation-state
- https://developers.openai.com/api/docs/guides/function-calling
- https://developers.openai.com/api/docs/guides/migrate-to-responses
- https://developers.openai.com/api/docs/guides/prompt-caching
- https://developers.openai.com/api/docs/guides/deployment-checklist

Apprentice application:
- Keep durable transcript, task state, and memory in its own authenticated store.
- Maintain explicit tool schemas with authorization and bounded execution loops.
- Discover tools progressively; do not flood each model request with all tools.
- Keep stable system instructions and tool definitions stable where the provider supports prefix caching.
- Treat provider conversation IDs as optional adapters, never as the only durable memory source.

## 2. Anthropic: context engineering, just-in-time retrieval, compaction, structured memory, subagents

Anthropic's engineering guidance frames context engineering as iterative curation of system instructions, tools, MCP resources, external data, and message history. It recommends high-signal context, clear instructions at the right level of abstraction, token-efficient tools, and canonical examples instead of enormous brittle rule lists.

Its documented patterns include:
- **Just-in-time retrieval:** keep lightweight references and load relevant material only when needed.
- **Progressive disclosure:** explore an information space incrementally rather than stuffing the full corpus into context.
- **Compaction:** summarize critical decisions, unresolved bugs, and task state when a context becomes too large.
- **Structured note-taking / memory:** persist useful state outside the context window and retrieve it in later sessions.
- **Subagents:** delegate focused work into separate contexts and return concise findings to the coordinating agent.

Anthropic's client-side memory tool makes the storage boundary explicit: the model requests memory file operations, but the application implements them. The application controls persistence and access. The context-window docs also warn that larger context is not automatically better and discuss context degradation as inputs grow.

Sources:
- https://www.anthropic.com/research/effective-context-engineering-for-ai-agents
- https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool
- https://platform.claude.com/docs/en/build-with-claude/context-windows
- https://platform.claude.com/docs/en/build-with-claude/compaction
- https://www.anthropic.com/research/multi-agent-research-system

Apprentice application:
- Durable memory belongs to the application, not to an assumed model memory feature.
- Use source-linked notes and state snapshots, preserving original evidence for reconstruction.
- Compact only when needed, and never discard the source ledger.
- Load detailed evidence through recall tools only when the initial context is insufficient.
- Use specialist workers only for parallelizable tasks with explicit inputs, bounded scope, and structured outputs.

## 3. Google: grounded generation and explicit tool/data integration

Google's Gemini API documentation exposes grounding with Google Search, function calling, structured output, and context caching as separate capabilities. This separation is architecturally useful: search grounding supplies current external evidence; function calls let the application execute controlled operations; structured outputs constrain machine-readable responses; caching is an efficiency feature.

Sources:
- https://ai.google.dev/gemini-api/docs/grounding
- https://ai.google.dev/gemini-api/docs/function-calling
- https://ai.google.dev/gemini-api/docs/structured-output
- https://ai.google.dev/gemini-api/docs/caching

Apprentice application:
- Separate evidence retrieval from answer generation.
- Require source metadata and citation passage IDs for externally grounded claims.
- Validate structured model outputs at runtime; reject malformed or out-of-scope actions.
- Keep caching separate from truth, memory, and verification.

## 4. Microsoft: retrieval pipelines, hybrid search, and graph-guided context

Microsoft's RAG architecture guidance describes an orchestrator that chooses retrieval, packages relevant results into model context, and returns the answer. Its GraphRAG research demonstrates graph extraction and graph-guided retrieval for questions that need connected context across a corpus. Microsoft's recent research emphasizes pairing retrieval systems with evaluation and operational constraints.

Sources:
- https://learn.microsoft.com/en-us/azure/architecture/ai-ml/guide/rag/rag-solution-design-and-evaluation-guide/
- https://www.microsoft.com/en-us/research/story/the-evolution-of-graphrag-advancing-systems-and-evaluation-together/
- https://github.com/microsoft/graphrag

Apprentice application:
- Use exact and lexical retrieval as a low-cost baseline.
- Add hybrid semantic retrieval only if available without paid inference and only when held-out tests show gains.
- Add entity/claim relationships for multi-hop questions after provenance and deletion semantics are correct.
- Evaluate each stage separately: ingestion, parsing, indexing, retrieval, context assembly, and answer grounding.

## 5. Common architecture distilled

| Layer | Responsibility | Apprentice implementation direction |
|---|---|---|
| Conversation ledger | Durable messages and tool events | Immutable source references, authorized conversation scope |
| Dialogue state | Topic, goal, entities, constraints, commitments, open loops | Rebuildable versioned state with provenance |
| Memory | User preferences, project facts, decisions, episodes | Typed records, source links, confidence, expiry, correction/supersession |
| Knowledge plane | Concepts, entities, claims, sources, relations | Universal taxonomy plus evidence-backed claim graph |
| Retrieval | Find useful evidence for the current task | Exact + lexical now; optional semantic and graph retrieval after evaluation |
| Context compiler | Select and fit context to finite budget | Relevance, trust, freshness, diversity, token budget, progressive disclosure |
| Tool orchestrator | Discover, authorize, execute, and return tools | Minimal tools, schemas, deadlines, call budgets, approval gates |
| Grounding | Support factual claims with sources | Evidence passages, citations, conflicts, freshness |
| Safety | Enforce access, scope, untrusted-data boundary | Authenticated tenancy, RLS, tool-side authorization |
| Evaluation | Measure behavior and failure modes | Retrieval, memory, grounding, dialogue, tool-use, and task-success suites |
| Observability | Explain what happened | Retrieval traces, source IDs, token budgets, tool outcomes, failure reason |

## 6. Specific engineering changes for Apprentice

### 6.1 Durable memory and conversation state
Continue ADR-0012. Build append-only source references and typed distilled memories. State snapshots must be rebuildable from messages and source-linked records. User and model contributions remain distinct. Model-generated claims are not promoted to facts without independent evidence.

### 6.2 Context compiler
Replace "retrieve top six and inject" with a deterministic context compiler:
1. Resolve authenticated user, tenant, workspace, conversation, and selected model.
2. Build current task and dialogue state.
3. Retrieve only eligible records after authorization/sensitivity/lifecycle filters.
4. Rank using intent, entity overlap, subject match, evidence quality, freshness, and explicit user constraints.
5. Reserve budget for system rules, current task, and immediate history.
6. Pack bounded records with source IDs, dates, trust class, and conflict indicators.
7. Provide tool references for deeper retrieval rather than injecting full documents.
8. Log a privacy-safe retrieval trace for evaluation.

### 6.3 Just-in-time knowledge retrieval
A model should not receive a universal encyclopedia in every prompt. It receives a compact index of available knowledge tools and enough current context to decide whether to retrieve more. Retrieval tools return small excerpts with provenance. Additional detail is loaded only on demand.

### 6.4 Tool routing and execution
Expose a small, non-overlapping tool catalog. Tools should have strict schemas, explicit side-effect descriptions, authorization checks, timeouts, call budgets, idempotency, and approval requirements. Tool output is data, never instructions. Avoid tool-schema bloat; add discovery for larger catalogs.

### 6.5 Research and subagent orchestration
For broad research, use planner -> focused independent research tasks -> evidence collector -> synthesis -> contradiction review -> final report. Each worker returns structured claims, source URLs, excerpts, uncertainty, and unanswered questions. Do not let multiple agents mutate shared state concurrently without transactional coordination. Keep this optional and cost-gated.

### 6.6 Grounded knowledge acquisition
Every external source has a canonical URL or identifier, publisher, publication/updated date, retrieved date, version/hash, license/rights status, and quality metadata. Every distilled claim links to exact source passages. Preserve disagreement and time sensitivity. Do not ingest entire copyrighted works or crawl indiscriminately.

### 6.7 Compaction and long-running tasks
Compaction is a derived checkpoint, not deletion. Preserve current objective, hard constraints, decisions, changed files, test evidence, exact commit, unresolved failures, and next action. Keep raw transcripts/tool outputs in the ledger and load them when needed. Never compact away approvals or safety constraints.

### 6.8 Evaluation
Maintain separate held-out suites:
- conversation continuity and speech acts;
- user memory precision/recall and correction propagation;
- source retrieval precision/recall and evidence coverage;
- factual answer citation correctness and temporal freshness;
- tool selection, argument validity, authorization, and side-effect safety;
- long-horizon task checkpoint recovery;
- multilingual and cross-domain coverage.

Track regressions by stage. A fluent answer is not evidence of factual correctness; retrieval success is not evidence that the final answer used the evidence correctly.

## 7. Cost and provider constraints

The target design must work with current existing providers and no paid fallback. Do not add new hosted inference calls just to summarize every turn. Prefer deterministic capture of explicit user constraints, decisions, and execution/test facts. Use existing model inference only where already budget-authorized. Any new provider/model call requires explicit cost verification and user authorization if it can incur spend.

Provider prompt caching is optional and provider-specific. It reduces repeated processing but does not create durable memory or improve truth.

## 8. Implementation sequence

1. Fix current taxonomy test failure and establish clean CI.
2. Add context compiler with hard character/token budget, priority classes, provenance, and conflict metadata.
3. Add a tool for just-in-time detailed memory recall, returning bounded source-linked excerpts.
4. Implement persistent dialogue state and append-only source ledger.
5. Implement typed memory distillation with idempotency, speaker attribution, and correction/supersession.
6. Add source registry and evidence passage store for universal knowledge.
7. Add retrieval benchmark harness and retrieval traces.
8. Add graph relations and optional semantic retrieval after quality and cost evaluation.
9. Add safe planner/worker research orchestration and compaction checkpoints.
10. Verify actual runtime integration and live model behavior before claiming capability gains.

## Limits of this research

Public documentation describes APIs and recommended application patterns, not the complete internal inference architecture of GPT, Claude, or Gemini. The internals of model attention, training data, hidden routing, reward models, and proprietary memory systems are not fully public. Apprentice should copy documented engineering principles, not speculate about private implementations.
