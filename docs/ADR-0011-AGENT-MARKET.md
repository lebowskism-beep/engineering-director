# ADR-0011: Time-boxed agent market and task assignment

- Status: Partially implemented, not integrated with Director or durable scheduler
- Date: 2026-12-24
- Scope: Specialist-agent eligibility, competitive bids, assignment scoring, and bounded fallback.

## Context

The Director needs a repeatable way to choose the best specialist for a task without allowing agent selection to become a scheduling bottleneck. Fixed role-to-agent mappings are simple but do not account for differences in verified expertise, historical quality, task-specific capability, availability, cost, or execution speed.

A pure highest-bid-wins auction is not appropriate. It can reward overconfidence or price rather than task fit. A low-cost agent is not useful when it lacks required capabilities, and a high-confidence claim is not evidence of historical performance.

## Decision

Introduce an application-owned Agent Market. It is a bounded selection mechanism, not an authority for billing, permissions, or task execution.

### Eligibility before competition

The Director supplies a task contract containing:
- Required specialist role.
- Required model capabilities.
- Billing class and privacy class.
- Hard task budget.
- Maximum acceptable execution duration.
- Acceptance criteria and task scope.

Only available candidates matching role, every required capability, billing policy, privacy policy, and baseline budget/time limits may compete. Ineligible candidates cannot compensate with a higher score.

### Bid contract

Each eligible agent may submit:
- Estimated cost.
- Estimated duration.
- Confidence of meeting the acceptance criteria.

Role expertise, capability proficiency, similar-task experience, and historical success rates come from the versioned agent registry and verified outcome records, not self-reported bid claims.

Bids are sealed from competing agents during the auction. The initial implementation uses one bid per candidate and does not support strategic counter-bidding.

### Scoring

The initial configurable score is:

| Dimension | Weight |
|---|---:|
| Role-specific expertise | 25% |
| Verified historical success | 25% |
| Required-capability proficiency | 20% |
| Confidence calibrated by verified experience | 15% |
| Cost efficiency within budget | 10% |
| Speed within deadline | 5% |

The weights are versioned policy, not universal constants. The system must retain score breakdowns for audit and later calibration. Missing historical evidence scores conservatively rather than being treated as success.

The winner is the highest-scoring valid bid. Deterministic tie-breakers are lower cost, shorter duration, then stable agent ID. The highest price does not win by itself.

### Time and budget bounds

- Default auction deadline: 2 seconds.
- Configurable deadline: 100 ms to 5 seconds.
- Maximum invited candidates: 5 initially.
- Bids arriving after timeout are ignored.
- Invalid, over-budget, over-duration, or policy-incompatible bids are rejected.
- A failed or empty auction immediately falls back to deterministic ranking using registry estimates.
- The fallback must itself satisfy eligibility, budget, and deadline constraints.
- Free-only tasks never fall back to paid billing classes.
- Agent Market cannot authorize paid usage or increase task budget.

### Teams and task graphs

The first implementation selects one agent per task. Team composition is deferred until the orchestrator can express explicit subtasks and dependency edges. A team must be evaluated as a bounded set of assignments, not as an unbounded committee. Independent review remains a separate task when acceptance policy requires it.

### Reputation and learning

Update reputation only from verified outcomes: acceptance criteria, independent review, test results, cost, latency, retries, and user acceptance where available. Track performance by role and task category. Do not let agents grade themselves or count repeated model-generated claims as independent evidence.

Use historical outcomes to calibrate score weights only through versioned offline evaluation. Changes to assignment policy require benchmark evidence and rollback capability.

### Safety and governance

- Agent Market does not grant tools, roles, workspace access, or approval authority.
- Candidate eligibility is checked before bids are requested.
- Model routing independently enforces billing, privacy, and capability constraints.
- Paid usage, secrets, production changes, migrations, destructive actions, merges, and deployments remain behind existing approval gates.
- Store bounded bid metadata and score explanations. Do not persist full prompts or sensitive task payloads as market telemetry.
- A timeout never blocks the Director from using deterministic fallback.

## Implementation plan

1. Add pure eligibility, bid validation, scoring, and deterministic ranking contracts.
2. Add a bounded asynchronous auction with abort signaling and a deterministic fallback.
3. Connect verified outcome aggregates from orchestration history.
4. Integrate the market with Director planning and the durable scheduler.
5. Add category-specific reputation calibration and offline evaluation.
6. Consider team bids only after task decomposition and conflict controls are proven.

## Acceptance criteria

- Ineligible agents cannot win regardless of score.
- Free-only and privacy constraints are hard filters.
- Bids exceeding cost or duration bounds are rejected.
- Auction collection stops at the configured deadline.
- A late or failed bidder cannot stall assignment.
- Fallback is deterministic and obeys the same hard eligibility and budget constraints.
- Score components and selection method are auditable.
- Historical reputation is derived from verified task outcomes.
- Agent selection cannot grant permissions or approve spending.
