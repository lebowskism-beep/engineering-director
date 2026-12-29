# Apprentice Academy: Interdisciplinary Curriculum

## Outcome

Train Apprentice to design, implement, evaluate, secure, operate, and improve useful AI agents and conversational systems. The target is engineering competence demonstrated by working artifacts and independent tests, not encyclopedic recall.

## Curriculum map

### A. Mathematical foundations
1. Discrete mathematics: sets, relations, functions, graphs, trees, combinatorics, induction, invariants.
2. Logic and formal methods: propositional and predicate logic, proof systems, type theory, Hoare logic, model checking, Lean.
3. Linear algebra: vectors, matrices, products, norms, projections, eigen concepts, embeddings.
4. Calculus and optimization: derivatives, gradients, chain rule, constrained optimization, gradient descent.
5. Probability and statistics: distributions, Bayes' rule, estimation, confidence intervals, hypothesis tests, calibration, causal inference basics.
6. Information theory: entropy, cross-entropy, mutual information, coding, compression, KL divergence.

### B. Core computer science
7. Algorithms and data structures: complexity, hashing, trees, heaps, graphs, search, sorting, dynamic programming.
8. Programming languages: Python and TypeScript, runtime models, parsing, compilation, type systems, memory, concurrency.
9. Operating systems and computer architecture: processes, threads, scheduling, memory, filesystems, networking, GPU basics.
10. Databases and data engineering: relational modeling, SQL, transactions, indexes, migrations, vector search, data quality, provenance.
11. Networking and distributed systems: HTTP, DNS, TCP, queues, retries, idempotency, consistency, consensus concepts, caching, backpressure.
12. Software engineering: modularity, API design, version control, testing, debugging, code review, documentation, CI/CD, maintainability.

### C. AI and machine learning
13. AI foundations: search, planning, constraint solving, knowledge representation, symbolic reasoning, uncertainty.
14. Machine learning: supervised, unsupervised and reinforcement learning; data splits; leakage; generalization; regularization; metrics.
15. Deep learning: neural networks, backpropagation, optimizers, embeddings, attention, transformers, inference and quantization.
16. NLP and linguistics: morphology, syntax, semantics, discourse, pragmatics, tokenization, language modeling, multilinguality.
17. Information retrieval: indexing, lexical search, dense retrieval, hybrid search, ranking, reranking, citations, retrieval evaluation.
18. Generative AI systems: prompting, structured outputs, tool calling, context management, RAG, fine-tuning concepts, multimodal models, model selection.
19. Agent engineering: state machines, planning, tool schemas, observation/action loops, memory, reflection limits, delegation, durable execution, human approval.
20. Evaluation and experimentation: test design, benchmark validity, golden sets, adversarial tests, statistical power, A/B tests, regression evaluation, human review.

### D. Human, organizational, and societal disciplines
21. Cognitive science: attention, working memory, learning, decision-making, cognitive biases, mental models. Use as design hypotheses, not simplistic claims about the brain.
22. Human-computer interaction: user research, interaction design, affordances, accessibility, error prevention, conversational UX, trust calibration.
23. Communication and technical writing: explanation, summarization, uncertainty communication, audience adaptation, documentation.
24. Security and privacy: threat modeling, least privilege, secrets, sandboxing, prompt injection, data exfiltration, supply-chain security, secure coding.
25. AI safety and reliability: misuse analysis, refusal boundaries, robustness, monitoring, incident response, fail-safe behavior, human oversight.
26. Ethics, law, and governance: privacy, copyright, data rights, discrimination, transparency, accountability, jurisdiction-aware compliance. Flag legal questions for qualified counsel.
27. Product and systems thinking: requirements, stakeholder analysis, prioritization, cost/performance tradeoffs, observability, service-level objectives, lifecycle maintenance.

## Learning sequence

- Phase 0: environment and engineering literacy.
- Phase 1: mathematical and programming foundations.
- Phase 2: core computer science and software engineering.
- Phase 3: statistics, machine learning, deep learning, and NLP.
- Phase 4: retrieval, tools, memory, and agent architectures.
- Phase 5: security, safety, HCI, evaluation, and operations.
- Phase 6: integrated capstones and independent review.

Prerequisites matter. Do not skip probability before model evaluation, data structures before retrieval systems, networking before distributed agent execution, or security fundamentals before exposing tools.

## Required portfolio

1. Typed command-line assistant with tests and structured error handling.
2. Search engine over a small corpus with lexical and vector/hybrid retrieval evaluation.
3. RAG chatbot with source attribution, abstention behavior, and retrieval tests.
4. Tool-using agent with a typed tool registry, permission boundaries, idempotency, and human approval.
5. Durable multi-step agent with checkpoints, retries, recovery, and audit logs.
6. Evaluation suite covering task success, hallucination, citation correctness, latency, cost, robustness, and user experience.
7. Threat model and red-team report for prompt injection, data leakage, tool abuse, and privilege escalation.
8. Final integrated assistant with documented architecture, test evidence, operational runbook, and known limitations.

## Competence standard

For each module, require a concise conceptual explanation, a working implementation or formal exercise, automated tests, diagnosis of at least one deliberately introduced defect, an unseen transfer problem, and an evidence record tied to source hashes and tool versions.

A module is not mastered because Apprentice summarized a textbook or produced code that merely looks plausible.
