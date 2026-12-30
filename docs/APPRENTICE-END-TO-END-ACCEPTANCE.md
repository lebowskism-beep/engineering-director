# Apprentice: end-to-end goal and acceptance ledger

**Last reconciled:** 2026-12-30  
**Canonical product name:** Apprentice  
**Repository:** `lebowskism-beep/engineering-director` (historical repository name)  
**Purpose:** Preserve the complete product goal across release work and later platform evolution. This ledger supplements, and does not weaken, `docs/FULLY-WORKING-RELEASE-CANDIDATE.md`.

## Product outcome

The user supplies a project brief. Apprentice should turn it into a working finished product through one coherent, observable workflow:

1. Nova/ChatGPT helps clarify intent, develops an expert executable brief, and remains available for ordinary conversation, research, reasoning, planning, and technical review.
2. Apprentice converts the approved brief into a project plan, acceptance criteria, milestones, bounded tasks, dependencies, and an execution strategy.
3. Apprentice executes through authorized agents and paired local workers, tracks progress, asks for approvals only at defined authority boundaries, and supports pause, resume, cancellation, and recovery.
4. Apprentice tests the actual result, diagnoses failures, repairs them, reruns regression checks, and independently verifies the finished artifact.
5. Apprentice packages and presents the real deliverable with launch/use instructions, previews where applicable, artifact bytes and hashes, test evidence, provenance, limitations, and a usable handoff.

A build, generated source tree, completed task list, mocked test, or agent assertion is not by itself a finished product. The acceptance standard is that the requested artifact works on first intended use in its declared target environment, matches the approved brief, and has evidence tied to the exact artifact/version.

## Full product goals

| Goal | Acceptance evidence | Current status (2026-12-30) |
|---|---|---|
| End-to-end brief-to-product workflow | A representative user brief is planned, executed, tested, repaired if needed, packaged, and delivered without hidden manual engineering steps | **Not accepted.** Existing planning, Eve execution, worker, sandbox, and artifact foundations exist; complete one-click product journey has not been demonstrated |
| First-use product quality | Independently launch/use the exact finished artifact in its target environment; primary journey and all required features work; regression evidence and artifact digest recorded | **Not accepted.** No complete end-to-end delivered product has been independently accepted |
| Nova conversational lane | User can hand off ordinary conversation, reasoning, research, planning, and project-aware dialogue; answer returns to the same durable conversation with provenance | **Partially implemented.** PR #46 adds durable assignment, authenticated MCP discovery/claim/result, and UI; a real approved ChatGPT MCP OAuth round trip has not been performed |
| Nova engineering/director lane | Nova can create expert executable prompts, review architecture/code/evidence, help unblock Apprentice, and supervise acceptance | **Not yet integrated end to end.** Current chat transport is a foundation, not proof of the full director workflow |
| Apprentice autonomous engineering | Task decomposition, bounded parallel work, implementation, testing, self-repair, regression, review, and exact-head acceptance | **Partially implemented.** Eve orchestration, specialist agents, sandbox tools, worker queue and recovery foundations exist; the full lifecycle is not live-accepted |
| Frink collaboration | Frink can use Apprentice through an authenticated, auditable interface and receive task/context/results without bypassing policy | **Not verified.** No Frink machine access or real Frink-to-Apprentice round trip has been performed |
| Responsive phone/PC control surface | Usable responsive web/PWA experience with persistent project context, live progress, approvals, pause/resume/stop, previews, artifacts, and notifications | **Partially implemented / not accepted.** Web UI and Android client exist; complete PWA, notification, control, and real-device acceptance remains open |
| Web and PC software | Deliver packaged working websites/web apps and desktop software, not merely source or instructions | **Not accepted end to end.** Existing web engineering tools do not prove finished-product packaging and first-use quality |
| Mobile applications and games | Build, package, install, launch, and verify on supported physical device(s) | **Not accepted.** Android debug builds exist historically; release signing and physical-device acceptance remain open |
| PC games | Deliver a runnable game build and verify the real gameplay loop, assets, controls, and packaging | **Not accepted end to end** |
| 3D/design assets | Produce usable assets with provenance and inspectable previews; Daedala is a planned specialist, not a live capability | **Planned/partial.** Daedala architecture is documented; adapter, isolation, CPU tests, and actual artifact workflow are not accepted |
| Video and audio | Deliver playable/exported media files and independently verify duration, encoding, playback, and requested content | **Not accepted.** No complete pipeline demonstrated |
| Local/free execution | Normal workflow uses genuinely free/local resources; server-enforced budgets and quotas; no paid/metered fallback or hidden charges | **Partially implemented.** Local Ollama and local-worker foundations exist; real supported-host and full workflow verification remain open |
| Security and authority | No secret exposure; strict tenant/workspace isolation; least privilege; explicit grants; audit trail; no unauthorized production deployment, merge, spend, credential changes, or destructive actions | **Partially verified.** CI has migration/RLS proofs; live Preview request-level security and full independent review remain open |
| Durable project memory/context | Conversations, decisions, task state, evidence, and artifact provenance persist and recover across reload/restart with scoped access | **Partially implemented.** Durable chat and orchestration stores exist; full cross-surface memory lifecycle and real restart acceptance remain open |
| Evidence and auditability | Every completion claim links exact commit, artifact digest, environment, test outputs, provenance, and limitations | **Partially implemented.** Several workflows produce CI and E2E evidence; no complete delivered-product evidence bundle has been accepted |
| Apprentice training/learning track | Curriculum compiles and executes in the declared environment; evidence includes compiler output, zero exit, explanation, unseen exercise, and session record | **Not accepted.** Mathlib material was drafted, but Lean/Lake compilation and learner mastery were not established |

## Hard constraints and authority boundaries

- **$0 operating constraint:** no paid or metered model calls, hosted execution, infrastructure, quota overages, or silent fallback. Use only verified free/local capacity. If unavailable, pause or queue and explain why.
- ChatGPT subscription access is not an API entitlement. Do not claim that this conversation is callable by Apprentice in the background. The supported near-term Nova path is an explicitly authorized interactive MCP client or user-mediated handoff.
- Do not expose secrets in prompts, browser state, logs, artifacts, or worker environments.
- No merges to `main`, production deployment/migration, spending, credential/account changes, or destructive actions without the specific required authorization. Keep current PRs draft and unmerged unless explicitly approved.
- User retains overall authority. Routine code changes and tests for a specifically reported Apprentice defect may proceed under the user's bounded self-repair authorization; that does not authorize unrelated scope or release actions.
- Preserve copyright and all third-party license notices.
- Keep Frink quiet unless asked or blocked. Do not claim Frink is connected or has run anything without evidence.
- Distinguish **implemented**, **unit/integration tested**, **exact-head CI verified**, **live accepted**, and **release accepted**. Never promote one evidence level into another.

## Current verified checkpoint

### Pull requests and exact revisions
- PR #44, visual workspace overhaul: open, draft, unmerged; head `a00981ea0713850aa7c61db6cb48cfc2fa6c6663`.
- PR #45, durable workspace conversations: open, draft, unmerged; head `21fb1acb005ddd28f0fb141e662bfb741a5ac4ba`.
- PR #46, Nova chat assignment transport: open, draft, unmerged; current head is recorded by the live PR metadata. The latest identity-consistency repair aligns the durable assignment row ID with the immutable contract ID and adds a database constraint plus regression assertions.
- PR #44 has not been changed or merged by this work. PR #45 and #46 remain unmerged.

### PR #46 evidence
- An earlier E2E workflow on pre-repair head `a68869eafe7f4a743b1708cfd6a00424cd026b05` was cancelled when the branch advanced. Its production build had started but browser journeys did not run.
- The latest branch head includes a fix for a discovered assignment identity mismatch: the database row ID now uses the immutable contract assignment ID, and migration 0031 checks that the row and payload identities agree. A focused unit assertion and SQL migration assertion were added.
- **No exact-head CI or E2E pass is claimed for the latest repaired commit.** New workflow runs must complete on the exact current PR head before this slice is considered CI-verified.
- CI/E2E mocks verify UI and API behavior. They do not prove a real ChatGPT MCP client connected or answered.
- Migration 0031 and its tests run only in CI's disposable database. No production migration was applied.
- No deployment, merge, spend, or credential change occurred.

### Known blocking gaps
1. Complete PR #46 exact-head CI, fix failures, and rerun on the resulting exact head.
2. Perform an authorized real MCP OAuth round trip only after the user configures the free/approved client; until then, pending state is the honest result.
3. Complete durable chat lifecycle: reconnect/reload, assistant response rendering, failure/expiry/retry, cancellation, and conversation ownership tests across browser and mobile.
4. Validate that context sent to Nova is minimal, scoped, immutable, and correctly redacted; review assignment leases, grants, replay, and revocation.
5. Complete worker key lifecycle/pairing CLI, real Linux host/daemon/image validation, concurrency/rate limits, and full queue-to-result E2E.
6. Complete live Preview app startup, request-level authorization, storage integrity/restore, and rollback only under the applicable explicit release authorization.
7. Complete Android physical-device and signed private-release acceptance.
8. Complete local vision model and screenshot workflow on a real configured local model.
9. Complete the first-use artifact pipeline for each promised deliverable class, with independent artifact verification.
10. Implement and accept the Daedala worker adapter before advertising 3D capability.
11. Complete video/audio pipelines before advertising those as finished deliverable classes.
12. Complete training compiler/exercise evidence if the learning track remains in the product scope.
13. Complete independent security review, backup/restore, operator docs, and release-readiness evidence.

## Work sequencing rule

Finish the current durable chat/Nova transport safely, then proceed through the highest-dependency blockers: authenticated project context and task orchestration, real paired local worker operation, artifact registry/packaging/independent first-use validation, client lifecycle and release gates. Keep the complete product goals visible, but do not destabilize a release candidate by silently importing speculative post-release features. Record any deferred item here with its evidence level and reason.

The project is **not yet a Fully Working Release Candidate** and must not be described as one until every critical gate in `docs/FULLY-WORKING-RELEASE-CANDIDATE.md` is evidenced on the exact candidate.
