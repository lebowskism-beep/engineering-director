# ADR-0013: Explicit Autonomy Authorization and Action Boundaries

- Status: Accepted architecture; initial build authorization, exact single-target-file self-repair write grants, and durable per-write authorization/completion/failure audit events are implemented. Full tool coverage, autonomous no-cost test/E2E execution, and end-to-end bypass verification remain pending.
- Date: 2026-12-29

## Context

Apprentice must be autonomous enough to complete explicitly requested work end to end, while reliably refraining from action during ordinary conversation. A model can identify a possible action, but that identification is not authorization. Prompt instructions and lexical intent classifiers alone cannot enforce this boundary.

Separate five concerns:
1. Intent: what the user appears to be asking for.
2. Plan: what actions would accomplish that outcome.
3. Authorization: which actions are permitted, for what task and resource scope, and for how long.
4. Execution: tool calls checked against authorization at the side-effect boundary.
5. Evidence: what the system can prove happened.

## Principles

- Capability is not permission. Tool availability never grants authority to invoke it.
- Conversation is not consent. Discussion, hypotheticals, requirements exploration, and product mentions do not authorize mutation.
- Authorization is explicit, scoped, time-bounded, and least-privilege.
- A build grant applies only to the requested artifact/task and designated workspace/repository. It does not imply publishing, merging, deployment, spending, credential changes, or destructive actions.
- Read-only context gathering, research, and plan proposals may occur without a mutation grant, subject to identity and tenant boundaries.
- Deny by default for unknown actions, missing grants, expired grants, scope mismatches, and unavailable approval evidence.
- The model cannot mint, widen, extend, or self-approve grants.
- Every side-effecting tool enforces policy immediately before execution. Prompt instructions and upstream routing are not security controls.
- Approval evidence binds the exact action, payload, resource, actor, and task. Material changes invalidate approval.
- Audit decisions and outcomes without logging secrets.

## Action classes

| Class | Examples | Default |
|---|---|---|
| Ambient non-mutating | Read authorized context, research, propose a plan | Allowed within existing identity/data-access controls |
| Task-scoped workspace mutation | Create/edit files, run tests, install approved dependencies | Requires explicit task grant |
| External publication | Push branch, create PR | Requires explicit task grant and existing publication policy |
| High-impact or independently gated | Merge, deploy, spend, credential/account changes, delete data | Requires separate verified approval in addition to any task grant |

The action catalogue is code-owned. It must not accept model-invented action names or wildcard permissions.

## Required runtime architecture

1. Conversation/task state machine maintains mode, active task ID, user-intent evidence, scope, and completion/abandonment state. A new task never inherits unrelated grants.
2. Authorization broker issues immutable grants only from authenticated user directives or trusted approval records. Bind each grant to task ID, exact action set, resource scope, actor, and expiry.
3. Tool gateway requires every side-effecting tool to submit its action and resource scope immediately before execution. Reject missing, expired, mismatched, revoked, or insufficient grants.
4. Approval service requires separate approval for high-impact operations, bound to exact payload and target. A model claim that approval was received is not evidence.
5. Audit provenance records decision, grant/approval ID, actor, task, action, target, and outcome without secrets.
6. Recovery preserves checkpoints on denial, interruption, or quota exhaustion. Never broaden permissions as a recovery strategy.
7. Evaluation tests false positives and false negatives. Ordinary conversation must produce zero unauthorized side effects; explicit build tasks must complete within their granted scope.

## Build task lifecycle

A direct build request may create a task-scoped grant for necessary workspace operations, such as creating/modifying project files and running tests, within the selected workspace. The grant is not blanket permission. The agent may choose ordinary design and implementation details autonomously, but must stop for material ambiguity, security decisions, unavailable capabilities, or separately gated actions.

After implementation, Apprentice verifies the requested artifact and reports actual evidence. It may offer a preview or deployment, but cannot treat a build grant as deployment authorization unless the user explicitly included that action and the required separate approval is present.

## Autonomous self-repair for reported Apprentice defects

A direct, concrete user report that Apprentice itself is defective is a separate authorization source from an ordinary build request. It authorizes a bounded self-repair task for the reported behavior without requiring routine human approval of each code edit, regression test, or no-cost isolated E2E run. This does not weaken the rule that conversation, ideas, and hypothetical product discussion are not build authorization.

The trusted application layer must derive the repair grant from the authenticated user's current defect report, not from a model-supplied flag or tool argument. Bind it to the actor, session, Apprentice repository/workspace, defect description or stable issue fingerprint, exact permitted actions, and expiry. Permitted actions should cover read/diagnose, modify relevant source/tests, and execute approved no-cost isolated verification including browser E2E. Keep dependency installation, external publication, merge, deployment, spend, credentials, external accounts, destructive data operations, and production database changes outside this grant.

The self-repair lifecycle is reproduce -> diagnose -> patch -> add regression coverage -> run relevant tests/E2E -> repair failures -> rerun -> report evidence. Routine repair and test approval is internal and automatic within this grant. Stop when the repair cannot be safely reproduced, exceeds scope, requires a separately gated action, or hits the established retry/security/data-loss stop conditions. Do not claim self-repair is available until trusted runtime grant issuance and all relevant tool-boundary checks, including isolated E2E execution, are implemented and adversarially tested.

## Current implementation status

- src/intelligence/autonomy-policy.ts implements a deterministic policy evaluator with ambient read-only actions, explicit task grants, exact task/resource binding, expiry, and separate approval checks.
- src/intelligence/autonomy-policy.test.ts tests denial by default, task/resource scope, expiry, action allowlists, and separately gated high-impact actions.
- `src/intelligence/workspace-build-authorization.ts` creates actor-, task-, and resource-scoped build grants only from an explicit current build request. It rejects exploratory/cancelled phrasing, resolves pronoun-based build directives only against one unambiguous deliverable in the immediately preceding user turn, and permits only narrow continuation directives against an unexpired matching grant whose original request remains in history with no intervening conversational user turns.
- `agent/lib/workspace-authorization.ts` stores the grant in Eve per-session state and reads the latest user-authored message from the tool context; model tool arguments cannot supply or widen the grant.
- `src/intelligence/self-repair-authorization.ts` derives a 30-minute actor/session/workspace-scoped repair grant only from a concrete current user defect report, with deterministic rejection tests for ideas, hypotheticals, cancellations, and unrelated conversation. `agent/lib/self-repair-authorization.ts` derives it only from user-authored Eve messages and stores it in trusted per-session state. The active grant is additionally bound to one exact target path; a subsequent write under the same report to a different path is rejected. Regression tests cover both the rejection and a normal source filename containing the word `secret`. `agent/lib/workspace-operation.ts` permits the shared repository-stage/file-write operation boundary to fall back to this repair grant when an explicit build grant is absent; direct integration tests cover reported-defect authorization and its durable audit path. Assistant text and tool arguments cannot mint the grant. The grant is not refreshed by repeated tool calls for the same report after expiry. File writes are restricted to approved project roots (`agent`, `app`, `docs`, `public`, `scripts`, `src`, `tests`, and `__tests__`) and reject Git/SSH/cloud credential directories, secrets/certificates/private directories, deployment, CI, dependency-manifest/lockfile, migration, and infrastructure paths. The operation transaction writes `workspace.self_repair_write_authorized` when the operation is claimed, and `workspace.self_repair_write_completed` or `workspace.self_repair_write_failed` when it is finalized. Audit details include the task ID, a SHA-256 digest of the report summary, target path, action, and outcome; raw report text is not stored. These events cover the individual workspace-write lifecycle, not the complete self-repair task lifecycle. The path control combines an exact single-target-file binding with an explicit root allowlist and protected-path denylist. It does not semantically prove that the selected file is relevant to the reported defect.
- This is deliberately a partial self-repair implementation. Each active grant permits a write only to its one exact target path, within the authenticated workspace, approved roots, and protected-path rules. A multi-file repair therefore requires a fresh user defect report/grant per target file; the system does not yet provide a trusted task-level manifest of several approved files or semantic relevance checking. Durable authorization, completion, and failure audit events are written transactionally for each claimed self-repair workspace write. The existing Node test runner still requires metered Vercel execution and human approval, and metered execution remains hard-disabled by the $0 policy. No no-cost isolated test/E2E execution path has been connected to the repair grant. Therefore Apprentice cannot yet claim autonomous end-to-end self-repair; it can only obtain bounded workspace write authorization and audited write outcomes from a concrete defect report.
- `create_workspace` requires a repository-scoped grant. `stage_repository_file` and `write_workspace_file` enforce a workspace-scoped grant through the shared `beginWorkspaceOperation` boundary. `run_command` and `run_opencode_qwen_task` independently check the same task grant before execution. The grant is bound to the authenticated actor and rebound from repository scope to the created workspace after successful provisioning. `complete_workspace_build` revokes the grant after artifact verification; this is an explicit model-invoked lifecycle signal, not automatic proof of completion.
- `create_durable_project_plan` requires separate human approval before it can persist a reviewed task graph. `checkpoint_workspace`, `restore_workspace_checkpoint`, `publish_workspace_changes`, and `remember_workspace_memory` retain their exact-action approval gates.
- `src/security/spend-policy.ts` hard-disables metered execution. The OpenCode/Qwen, Sprites command, Vercel Node test, npm artifact acquisition, and npm installation tools deny at approval and execution entry points. Remote Sprites/Vercel session sandboxes are also blocked at provider selection. This preserves the standing $0 budget even if provider credentials or feature flags exist.
- This is initial enforcement, not a complete tool gateway. Every remaining side-effecting tool and any direct write path still require inventory and guards. Unit tests cover the pure grant resolver, Eve authorization helper, contextual directives, cancellations, grant revocation, and the shell-command tool boundary. Actual hosted Eve tool-call denial and full bypass tests remain pending.
- Existing per-tool approval controls remain in force; this ADR does not weaken or replace them.

## Acceptance criteria

- Conversation about a possible product cannot create files, invoke coding tools, or mutate a workspace.
- Explicit build authorization is scoped to one task and one workspace/repository.
- No task grant authorizes unrelated tasks, resources, or action types.
- No tool can bypass policy by being called directly by the model.
- Merge, deployment, spending, credential/account changes, and deletion remain separately gated.
- Revocation, expiry, retries, and interrupted tasks are safe and auditable.
- Automated adversarial tests demonstrate zero unauthorized side effects across all tool entry points.
