# Apprentice chat: latency, reliability, and flagship-grade agent experience

**Status:** engineering acceptance specification, not a claim that these targets are already met.  
**Branch:** `feat/chat-latency-reliability`  
**Parent checkpoint:** PR #46, commit `4e43ca525a230f24eee696f6187604762ceb0d31`.

## Product requirement

Chat must feel immediate, remain usable during slow model/provider work, and never lose an accepted user message. The user should be able to ask ordinary questions, reason through a problem, research, plan, and launch substantial engineering work from one coherent conversation. Long-running work must continue as a durable task with progress, approvals, cancellation, and recovery rather than holding the chat request open.

A fast acknowledgement is not a fast answer. Measure both separately.

## Latency targets (initial release objectives)

These are targets to measure on the declared supported deployment and hardware, not current measured performance.

| Measure | Target | Required behavior |
|---|---:|---|
| Composer feedback | immediate, local UI update | Disable duplicate submit; show the user turn immediately |
| Accepted-send acknowledgement | p95 <= 500 ms after request reaches the app, excluding authentication-provider latency | Return a durable turn/operation ID; do not wait for model completion |
| Warm local-model first visible token | p50 <= 1 s, p95 <= 2.5 s | Stream incrementally; expose model warm/cold state |
| Eligible free hosted-model first visible token | p50 <= 1.5 s, p95 <= 4 s | Stream incrementally; respect provider limits and report queue/rate-limit state |
| Inter-token stall while streaming | p95 <= 1 s when provider is actively generating | Keepalive/status events distinguish generation from a stalled connection |
| Conversation recovery | 100% of acknowledged turns recover after reload/reconnect | Server-side durable transcript is authoritative |
| Duplicate submission | zero duplicate turns for a reused idempotency key | Retry-safe writes and exactly-once visible transcript effect |
| Interrupted generation | recoverable, never silently marked complete | Persist partial output or explicit interrupted state; allow safe resume/retry |
| Chat transport availability | >= 99.5% monthly for the app-owned chat/API layer | Provider quota exhaustion is reported separately and never triggers paid fallback |

Record p50/p95/p99 by provider, model, warm/cold state, task tier, and region. Do not hide slow outliers in a blended average. Establish a measured baseline before claiming these objectives are met.

## Required architecture

### 1. Separate interactive chat from long-running agent work

- The interactive path acknowledges and persists a turn quickly, then streams output.
- Long-running coding, builds, browser work, and artifact creation become durable jobs with progress events.
- A chat request must not be held open for an entire multi-hour task.
- The conversation remains interactive while jobs run; the user can ask follow-up questions, inspect progress, approve gated actions, pause, resume, or cancel.

### 2. Streaming is the default

- Use a server-owned streaming transport with explicit event types: accepted, queued, model-selected, text-delta, tool-start, tool-result summary, approval-required, usage, completed, interrupted, failed, and retryable.
- Flush text deltas as they arrive. Do not buffer the complete answer before rendering.
- Send heartbeat/status events during legitimate long tool calls.
- Support reconnect from a durable event cursor; deduplicate by event ID.
- Handle client disconnect separately from task cancellation. A dropped browser connection must not accidentally destroy durable work.
- Cancellation must propagate to the active provider/worker where supported and leave a durable terminal state.

### 3. Reliability and recovery

- Persist user turns before acknowledging acceptance.
- Assign stable turn and idempotency IDs before the first network attempt.
- Use bounded retries with exponential backoff and jitter for transient transport failures only. Never retry non-idempotent tool actions without an idempotency contract.
- Refresh authentication safely; distinguish expired auth, provider rate limits, quota exhaustion, provider outage, malformed provider output, and internal errors.
- Resume from the last durable event after reload, network change, or process restart.
- Preserve partial assistant output with an explicit interrupted marker; never silently convert a partial answer into a completed answer.
- Provide a visible retry action that reuses the turn's idempotency identity where appropriate.
- Do not silently switch models/providers. Any fallback must be an explicitly eligible free/local route, visible in provenance, and within the user's data policy.

### 4. Model and capability routing

- Keep model identity, actual provider, billing class, tool support, context limit, vision support, and quota source in a server-validated registry. Do not trust client model labels.
- Separate fast conversational turns from high-reasoning engineering tasks, vision, and long-context work.
- Route only to verified free/local capacity under the $0 constraint. When no eligible quota or local worker is available, queue or pause with a clear explanation. Never call paid APIs or silently fall back.
- Treat provider names and model IDs as unverified until an actual provider endpoint/model catalog and quota policy are checked. A label in the UI is not proof of availability.
- Keep Nova/ChatGPT as an explicitly interactive, user-authorized lane. Do not pretend the current ChatGPT subscription is a callable background API.
- Preserve a user-visible choice of task mode while allowing safe automatic routing within the selected billing/data-policy envelope.

### 5. Flagship-grade agent harness

The product must compete through the complete system, not a model-name claim:

- repository-wide context acquisition, symbol/search navigation, dependency understanding, and durable project instructions;
- plan-first execution with acceptance criteria, dependency graphs, checkpoints, and user steering;
- isolated parallel specialist agents with bounded scopes and shared verified findings;
- first-class terminal, filesystem, Git, browser, test, build, and supported computer-use tools;
- MCP/plugin integrations with least-privilege grants, revocation, audit, and secret filtering;
- tool-result validation, prompt-injection defenses, sandboxing, and explicit authority boundaries;
- persistent task state, resume after interruption, retry, cancellation, and recovery;
- independent review, regression testing, artifact packaging, launch verification, and first-use acceptance;
- clear provenance for model, tools, commits, artifacts, test environment, and limitations.

A capable harness cannot make a weaker underlying model equal to a flagship model on every reasoning task. Model quality must be measured honestly with a repeatable evaluation suite; do not market model parity without comparative results.

## Evaluation and release gates

### Chat responsiveness suite
- Measure time to acknowledgement, first token, token cadence, completion, and reconnect recovery.
- Test cold and warm model starts, empty and large context, normal and peak concurrency, rate limits, quota exhaustion, network interruption, expired authentication, provider timeout, and provider outage.
- Include slow-provider simulation and deterministic fake streams for repeatable CI tests.
- Report p50/p95/p99 and failure rates. A passing unit test is not a latency benchmark.

### Conversation integrity suite
- Concurrent duplicate sends with the same idempotency key.
- Browser refresh during generation.
- Mobile background/foreground and network switching.
- Stream disconnect and cursor replay with no missing or duplicated events.
- Process restart while a turn is queued, generating, or awaiting a tool.
- Cancellation during generation and during a tool action.
- Provider error after partial output.
- Cross-tenant and cross-workspace access denial.

### General-purpose assistant suite

Treat Apprentice as a general-purpose agent, not a coding-only harness. The versioned suite must independently cover:

- ordinary conversation and multi-turn continuity without unnecessary tool calls;
- factual research with source quality, citations, uncertainty and freshness checks;
- analytical reasoning with explicit assumptions, counterarguments and defensible conclusions;
- planning with dependency ordering, feasibility, milestones and measurable acceptance criteria;
- learning and tutoring with conceptual accuracy, useful examples and adaptation to the learner's question;
- creative generation and writing transformations that satisfy detailed briefs and constraints;
- engineering tasks, evaluated separately for implementation correctness, debugging, tests, security and finished artifacts.

For every category, score task success, instruction adherence, factual or functional correctness, unnecessary tool-call rate, latency, token/quota cost, retry rate and human intervention. Include mixed-intent prompts to verify that classification selects the right workflow and does not let an incidental keyword override the user's actual goal. General-purpose benchmark results must not be inferred from coding scores.

### Agent capability suite
Maintain a versioned task set covering repository Q&A, architecture analysis, multi-file feature implementation, bug diagnosis and repair, test creation and failure repair, security review, web research, browser implementation and E2E, game/software packaging and first-launch testing, vision-assisted tasks where a verified local/free vision model is configured, and long-running tasks with interruption and resume.

Score correctness, test pass rate, regression rate, tool-use accuracy, instruction adherence, security violations, completion time, token/quota consumption, and human intervention. Compare candidate models on identical tasks and environments. Keep benchmark fixtures and results tied to exact commits and model versions.

### Finished-product gate

A task is not complete because the model answered, code compiled, or CI passed. The exact deliverable must be built, packaged, launched in its declared target environment, and exercised through its primary user journey. Store the artifact digest, measured byte size, environment, launch evidence, test results, provenance, and known limitations. If physical-device or user validation is required and has not happened, mark the task awaiting user validation.

## Delivery sequence

1. Instrument the existing chat path. Establish baseline timings, identify current buffering and failure modes, and add correlation IDs without logging message content or secrets.
2. Make the stream durable. Persist accepted turns and ordered stream events; add replay, reconnect, interruption, and cancellation semantics.
3. Separate chat from jobs. Return fast acknowledgements and move substantial work into durable orchestrations with progress updates.
4. Harden routing. Verify provider registry, local/free quotas, timeouts, circuit breakers, and explicit fallback eligibility.
5. Improve the client. Optimistic local feedback, streaming rendering, connection state, retry, resume, stop, and accessible error states across desktop/mobile.
6. Add benchmark and adversarial suites. Run latency, integrity, model-quality, security, and first-use artifact evaluations on exact commits.
7. Live acceptance. Test the real configured Preview stack, supported local hardware, and physical Android device before release claims.

## Non-negotiable constraints

- $0 out-of-pocket: no paid/metered inference, hidden overage, hosted execution, or silent paid fallback.
- No exposed secrets in prompts, logs, browser state, traces, or artifacts.
- No unauthorized production deployment/migration, merge to main, spending, credential changes, or destructive actions.
- User retains overall authority; routine bounded self-repair remains authorized only for a reported Apprentice defect.
- Keep PRs draft/unmerged until explicitly approved.
- Do not claim instant, reliable, flagship-equivalent, or finished-product behavior until the corresponding measurements and live acceptance evidence exist.

## Token efficiency acceptance

The objective is maximum useful task completion per token, not maximum token consumption. Token savings must never remove required reasoning, safety checks, tool results, or independent acceptance evidence.

For every model call, Apprentice should:
- Build a relevant context pack from the current brief, constraints, applicable repository facts, decisions, and open issues. Deduplicate repeated instructions and omit unrelated conversation history.
- Reuse stable prefixes and provider prompt caching where supported; keep variable task data after stable instructions.
- Retrieve only missing source ranges and send focused diffs for review. Do not repeatedly transmit unchanged repository files or full logs.
- Allocate context to task evidence first, reserve room for tool responses and recovery, and avoid filling unused context with irrelevant history.
- Choose reasoning effort, model tier, and output budget according to task complexity and consequence. Use high effort for hard architecture/debug/security/review tasks; low effort for routine transformations. Output caps must be sufficient for the complete answer or patch.
- Prefer deterministic local computation and tool calls over extra model calls when equivalent. Batch independent reads, but sequence dependent operations.
- Persist compact, provenance-linked checkpoints between stages so resumed work does not replay the whole transcript.
- Record provider-reported input, output, cached, and reasoning token usage where available, along with latency, model, task outcome, and quota reservation. Mark estimates separately from provider-reported values.
- Compare completion rate, defect rate, review findings, latency, and useful outcomes per token. A smaller prompt is not an improvement if it increases retries, regressions, or incomplete delivery.

Required reporting:
- Input/output/cached/reasoning tokens by model and task when the provider exposes them.
- Estimated versus provider-reported token counts and reservation error.
- Useful task completion per 1,000 tokens, with benchmark version and outcome definition.
- Repeated-context ratio and avoidable retry rate.
- Context utilization and truncation/compaction events.
- No paid inference, hidden overage, or automatic paid fallback. On free-quota exhaustion, checkpoint and pause.

Acceptance gate: demonstrate through a versioned benchmark suite that context packing and routing reduce token consumption or increase successful task completion per token without degrading correctness, security, or first-run acceptance. Do not claim token efficiency from prompt length alone.
