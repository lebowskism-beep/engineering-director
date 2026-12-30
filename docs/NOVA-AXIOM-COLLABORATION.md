# Nova + Axiom Collaborative Engineering Loop

**Purpose:** Make the combined human, conversational reasoning, and durable-agent system materially more capable than any participant working alone. This is an operating model and implementation target, not a claim that every capability described here is already live.

## 1. Roles and authority

### User: product owner and final authority
- Defines outcomes, constraints, priorities, and acceptable trade-offs.
- Retains authority over production deployment, protected-branch merges, external spending, credentials, destructive actions, irreversible changes, and scope expansion.
- Does not need to approve routine in-scope engineering decisions or bounded defect repairs already authorized.

### Nova: interactive architect, reviewer, and problem-solving partner
- Converts goals and rough ideas into testable product briefs, technical designs, acceptance criteria, and bounded work packages.
- Challenges assumptions, researches unfamiliar technologies, compares alternatives, identifies failure modes, and proposes experiments.
- Reviews Axiom plans, code diffs, test evidence, visual output, and claims independently rather than treating agent confidence as proof.
- Helps diagnose hard blockers, decomposes work, generates adversarial tests, and suggests repair paths.
- Maintains conversational continuity and explains consequential decisions in accessible language.
- Uses only verified access and capabilities. A ChatGPT subscription is not an API key or an inference entitlement.

### Axiom: durable execution, memory, coordination, and verification system
- Maintains project state, task graphs, artifacts, provenance, decisions, checkpoints, and evidence.
- Decomposes approved briefs into executable tasks and assigns eligible specialist workers.
- Executes only explicitly enabled capabilities under their sandbox, cost, data, and authority constraints.
- Runs tests, captures reproducible evidence, detects regressions, and prepares repair proposals.
- Coordinates independent review and prevents a task from being marked complete until its acceptance contract is satisfied.
- Reports blockers and asks for help with a precise question, relevant evidence, and attempted approaches.

### Specialist agents and tools
- Perform bounded work in their verified domain.
- Receive narrow task context and only the permissions required for that task.
- Return artifacts, exact source revisions, test results, provenance, uncertainty, and known limitations.
- Never inherit broader authority from a parent agent or from a successful prior task.

## 2. The force-multiplier loop

The default loop is:

1. **Frame:** Nova and the user clarify the outcome, constraints, and definition of done. Axiom records an approved brief and immutable project baseline.
2. **Decompose:** Axiom builds a dependency-aware task graph. Nova reviews architecture, sequencing, risks, and acceptance criteria. Tasks are split until each has a bounded scope and independently verifiable output.
3. **Parallelize safely:** Axiom assigns independent tasks to separate specialists/worktrees where practical. Shared-file conflicts, migration ordering, interface contracts, and resource contention are represented explicitly. Parallelism is not used when tasks have hidden dependencies.
4. **Execute:** Eligible workers implement the task in isolated workspaces. Axiom tracks leases, attempts, resource limits, approvals, and provenance. If no verified worker capability exists, Axiom states the limitation and prepares a reviewable work package rather than pretending execution occurred.
5. **Verify independently:** Tests are selected from the task's acceptance contract. A different worker or Nova reviews material changes. Exact commit, environment, commands, outputs, artifact digests, and failed tests are retained.
6. **Repair:** Failures become focused follow-up tasks linked to the original defect. Authorized routine repairs proceed without repeatedly asking the user. Scope expansion or protected actions stop for approval.
7. **Integrate:** Axiom integrates only compatible, reviewed outputs. Conflicts are resolved explicitly. CI and end-to-end tests run against the exact resulting head.
8. **Accept:** The deliverable is checked against the original brief in its actual target environment. Build success is necessary where applicable but never sufficient by itself.
9. **Learn:** Axiom records reusable findings, failure causes, benchmark results, and verified procedures. Nova reviews whether the lesson is generalizable. Unverified hypotheses remain labeled as such.
10. **Handoff:** The user receives the working artifact, how to run/use it, evidence, limitations, and any remaining user-side validation steps.

## 3. Work packages that let Nova and Axiom collaborate efficiently

Every material task should have a compact, machine-readable work package containing:

- Stable task ID, project/run ID, parent task, and dependency IDs.
- Outcome and explicit in-scope / out-of-scope boundaries.
- Relevant source files, exact commit SHA, design decisions, and trusted context references.
- Constraints: $0-only, allowed data, tools, sandbox, resource ceiling, and authority.
- Hypothesis or engineering rationale where an experiment is involved.
- Required artifacts and expected output schema.
- Acceptance tests, independent-review requirement, and failure conditions.
- Expected risks, rollback/recovery path, and escalation triggers.
- Evidence fields: environment, tool/runtime version, command, exit status, logs, artifact digest, test report, reviewer, and timestamp.

Axiom should present Nova with the smallest useful review bundle: brief, relevant diff, test evidence, unresolved questions, and exact decision requested. Avoid dumping entire repositories or noisy logs when a focused evidence package is sufficient.

## 4. Delegation and parallel work policy

- Parallelize independent research, test design, documentation, UI components, asset creation, and isolated modules.
- Serialize shared schema changes, migrations, lock-sensitive state transitions, release integration, and work with non-independent acceptance dependencies.
- Assign one accountable owner to each task. Reviewers must not silently rewrite the task owner's evidence.
- Use separate worktrees or isolated branches for concurrent code changes. Never allow agents to overwrite one another's working state.
- Define interfaces and file ownership before parallel implementation.
- Cap concurrency by measured CPU, memory, GPU, disk, and inference budget. Do not run more agents merely because the scheduler can.
- Require a merge/reconciliation task that checks compatibility, duplicate effort, dependency drift, and end-to-end behavior.
- A task is not complete because a subagent returned a confident summary. Its artifacts and evidence must be inspected.

## 5. Ask Nova for help at the right time

Axiom should request collaborative help when:
- It encounters ambiguous product intent or a consequential design fork.
- Its verified tools cannot perform a required step.
- It sees contradictory evidence, repeated failures, or a test gap.
- A task requires cross-domain reasoning beyond the assigned specialist's verified competence.
- It needs a second opinion on security, physics, scientific validity, UX, or architecture.
- It has a minimal reproduction and needs an adversarial test or independent diagnosis.

A good escalation includes:
1. What is blocked and why it matters.
2. What Axiom inspected and attempted.
3. Exact relevant code, logs, diffs, and test outputs.
4. Hypotheses already ruled out and those still open.
5. A specific question or decision needed from Nova.
6. What Axiom can continue safely while waiting.

Do not escalate routine implementation choices that are reversible and within the approved brief. Do not hide repeated failures by rephrasing the same request.

## 6. Nova-to-Axiom handoff and return protocol

The preferred handoff is an explicit, durable task package in Axiom, not an unstructured copy of a long conversation.

- Nova produces a concise executable brief and acceptance contract.
- Axiom acknowledges the exact brief version and constraints it will execute.
- Axiom returns a task/run ID and its proposed decomposition before consequential work.
- Progress updates report completed evidence, active blockers, and next verifiable milestone.
- Axiom returns exact artifact references and evidence, not only a natural-language summary.
- Nova reviews the returned evidence and either accepts, requests a bounded repair, or explains why the acceptance contract is not met.
- The final user-facing status is derived from durable task/evidence state, not manually asserted by the agent.

If direct Nova-to-Axiom transport is unavailable, use an explicit user-mediated handoff. Never simulate a provider call, infer access from a ChatGPT login, or silently invoke a paid/metered model.

## 7. Quality gates and completion semantics

Use distinct states:
- `proposed`: brief or plan exists, not approved for execution.
- `ready`: dependencies and permissions are satisfied.
- `running`: a worker owns a valid lease and is executing.
- `blocked`: missing permission, capability, dependency, resource, or decision.
- `verification_pending`: implementation returned, acceptance evidence incomplete.
- `review_pending`: independent review is outstanding.
- `repair_required`: acceptance failed and a bounded repair is authorized or proposed.
- `accepted`: all task-specific evidence and review gates pass.
- `awaiting_user_validation`: product is packaged but target-device or user-side validation remains.
- `delivered`: first-run acceptance is complete and the user has a usable artifact.
- `cancelled` / `failed`: terminal states with reason and preserved evidence.

Never conflate worker success, test success, code merge, deployment, or user acceptance. These are different events.

## 8. Continuous improvement and self-assistance

Axiom should use its own verified capabilities to accelerate its development:
- Inventory its own architecture and maintain a prioritized capability-gap ledger.
- Turn each gap into a bounded task with acceptance tests and a measurable outcome.
- Ask Nova to design or independently review difficult changes, then assign eligible implementation and test tasks to Axiom workers.
- Use Axiom to generate reproducible test fixtures, regression suites, benchmarks, documentation, and evidence reports.
- Run adversarial self-tests against permissions, cost enforcement, tenancy, cancellation, stale leases, output validation, and rollback.
- Compare actual task throughput, defect escape rate, repair time, test coverage, and resource cost before/after each orchestration improvement.
- Discover new tools/models/frameworks continuously, but admit them only through the existing Continuous Capability Evolution contract.
- Preserve a known-good release and test rollback before activating new self-improvement capabilities.

Self-modification must be staged and bounded. Axiom cannot approve its own authority expansion, disable its safety constraints, or declare its own work independently accepted.

## 9. Current implementation truth

This document defines the target collaboration operating model. It does not claim that all components are live.

At the time this contract was written:
- Durable project planning and task graphs exist.
- The local worker queue and durable orchestration task state still need an atomic, fenced integration.
- The inspected local worker capability is narrow and does not provide general source-code authoring.
- Nova/ChatGPT can collaborate interactively, but automated direct provider transport is not established.
- A complete, evidence-backed first-run delivery workflow remains a product acceptance target.

Implementation must update this section as capabilities become real and verified. Never promote a target-state capability into a current-capability claim without end-to-end evidence.

## 10. Success measures

Track whether collaboration actually multiplies useful output:
- Time from brief to first working artifact.
- Percentage of tasks completed without avoidable human interruption.
- First-run acceptance rate.
- Defect escape and regression rate.
- Mean time to diagnose and repair.
- Independent review findings per material change.
- Parallel task speedup after accounting for integration overhead.
- Rework caused by stale or incomplete context.
- Cost per accepted deliverable, including inference and compute; hard ceiling remains $0 unless explicitly changed.
- Percentage of claims traceable to exact artifacts and reproducible evidence.

Optimize for accepted, working outcomes per unit of time and permitted resources, not agent count, token volume, code churn, or activity.
