# Apprentice End-to-End Product Studio: System Design

**Status:** Target architecture; existing foundations and unimplemented integration work are distinguished below.  
**Date:** 2026-12-29  
**Scope:** A single-owner personal engineering and creation system that combines a premier conversational agent, autonomous project production, Nova collaboration, a cross-device control center, and verified artifact delivery. Multi-tenant organization, membership, billing, and auction machinery are legacy scaffolding to remove after dependency mapping, not product requirements.

## 1. Product outcome

A user can describe an outcome in ordinary conversation, refine it with the built-in assistant, approve a project brief, and have Apprentice plan, delegate, implement, test, repair, package, and deliver a working product. The user can supervise the entire lifecycle from a phone or PC.

The supported deliverable families are:
- Websites and web applications.
- PC software and games.
- Mobile applications and games.
- Images, 3D assets, and other design assets.
- Video and audio projects.

A project is not complete because an agent says it is complete. It is complete only when the required artifacts exist, their hashes and versions are recorded, the applicable validation has run, and the user can preview, launch, install, or download the result.

## 2. Product principles and hard constraints

1. **One coherent product:** chat, projects, tasks, workers, approvals, artifacts, and delivery share durable project identity and context.
2. **Conversation is the front door:** the user should not need to understand repositories, task graphs, model routing, or build systems to start work.
3. **The user remains product owner:** the system can make routine reversible engineering decisions inside an approved scope; consequential actions remain separately gated.
4. **Nova is a real engineering lane:** coding work can be delegated to Nova and returned as a reviewable patch or artifact, not merely discussed in chat.
5. **Evidence before claims:** preserve exact source revision, patch, test command, exit status, logs, artifact digest, and verifier identity.
6. **Phone and PC parity:** the same authenticated control plane works responsively on both; mobile is not a read-only companion.
7. **$0 out-of-pocket:** no paid or metered inference, hosted execution, infrastructure, or fallback. Quotas must be visible and enforced. A quota limit pauses or queues work; it never silently switches to a paid provider.
8. **No secret exposure:** credentials remain in approved secret stores or local worker key stores and are never copied into prompts, task packets, logs, or artifacts.
9. **No unauthorized publication:** no production deployment, production migration, merge to main, external spend, or credential/account mutation without its own explicit approval.
10. **Least privilege at the side-effect boundary:** prompts and lane routing are not authorization controls. The execution service validates task grants immediately before each mutation.



**Single-owner scope note:** the existing repository still contains tenant/workspace/RLS compatibility machinery. The target is not a public multi-tenant SaaS product. The cleanup sequence is tracked in `docs/PERSONAL-OPTIMIZATION-INVENTORY.md`; removal requires a dependency map, owner-scoped isolation proof, and Preview-only migration/rollback evidence. Preserve approvals, owner authentication, checkpoints, provenance, quota accounting, and safe execution throughout.

## 3. Logical architecture

```mermaid
flowchart TB
  U[User: phone or PC] --> UI[Responsive PWA Control Center]
  UI --> CHAT[Premier Chat Agent]
  CHAT <--> CTX[Conversation and Project Context]
  CHAT --> PO[Project Orchestrator]
  PO --> PLAN[Versioned Brief and Plan]
  PLAN --> QUEUE[Durable Task Graph and Queue]
  QUEUE --> ROUTER[Policy-Aware Lane Router]
  ROUTER --> APP[Apprentice Engineering Lane]
  ROUTER --> NOVACHAT[Nova Chat Lane]\n  ROUTER --> NOVA[Nova Coding Lane]
  ROUTER --> SPEC[Specialist Lanes]
  ROUTER --> LOCAL[Paired Local Worker]
  APP --> PATCH[Workspace Changes and Snapshots]
  NOVA --> PATCH
  SPEC --> PATCH
  LOCAL --> VERIFY[Isolated Execution and Verification]
  PATCH --> VERIFY
  VERIFY --> GATE[Quality and Acceptance Gate]
  GATE --> REG[Versioned Artifact Registry]
  REG --> HANDOFF[Preview / Launch / Install / Download]
  PO --> EVENTS[Durable Events and Notifications]
  EVENTS --> UI
  AUTH[Identity, Grants, Approvals, Audit] -. enforces .-> CHAT
  AUTH -. enforces .-> PO
  AUTH -. enforces .-> ROUTER
  AUTH -. enforces .-> PATCH
  AUTH -. enforces .-> HANDOFF
```

### 3.1 Control plane

The control plane owns one authenticated owner identity and one personal workspace, plus project records, briefs, plan versions, task dependencies, lane assignments, checkpoints, approvals, worker registry, events, artifacts, and audit history. It is the durable source of truth. Existing tenant/workspace IDs may remain as transitional compatibility keys until every database, RLS, storage, API, and worker dependency is mapped and migrated safely. They must not become a user-facing organization or multi-member product.

Models and workers are replaceable compute. They do not own authorization, project state, or the only copy of conversation memory.

### 3.2 Chat and project director

The built-in chatbot is the user's primary interface and project director. It:
- Understands ordinary conversation and asks only for material missing information.
- Maintains project-aware context using durable memory and just-in-time retrieval.
- Researches, explains, drafts briefs, compares designs, and answers general questions.
- Creates a versioned project brief and acceptance criteria when the user requests a build.
- Starts, inspects, redirects, pauses, resumes, and stops authorized work.
- Summarizes verified progress, blockers, decisions, test evidence, and deliverables.
- Can invoke read-only project tools without a mutation grant; workspace changes require task-scoped grants.

Chat must remain usable while a project runs. Chat messages and project events are separate records linked to the same project, so long-running work does not block conversation.

### 3.3 Project orchestrator

A project run has explicit lifecycle states:

`draft → ready_for_approval → queued → running → validating → awaiting_user → delivered`

Terminal or recovery states include `blocked`, `paused`, `cancelled`, and `failed`. State transitions are durable, authorized, idempotent, and audited.

Each project run contains:
- Original user brief and normalized requirements.
- Versioned expert specification, assumptions, and unresolved questions.
- Deliverable type and target platforms.
- Ordered phases, task graph, dependencies, and acceptance criteria.
- Constraints, budget policy, data classification, and approval gates.
- Lane assignments, attempt limits, checkpoints, and retry policy.
- Progress events, blockers, review findings, test evidence, and artifact references.

Plan edits create a new immutable version. Running tasks retain the version they were authorized against. Material changes to scope or payload invalidate affected approvals and require replanning.

Tasks are small, bounded, independently reviewable units. The orchestrator may run independent tasks concurrently within configured limits, but dependency order and resource budgets remain explicit.

## 4. Lane model and Nova integration

A lane is a typed worker adapter with declared capabilities, data policy, cost policy, concurrency, timeout, and result contract. The router selects lanes based on task requirements and policy, not model marketing labels.

### 4.1 Required lanes

| Lane | Primary responsibility | Initial policy |
|---|---|---|
| Apprentice engineering | Repository inspection, implementation, integration, task orchestration | Task-scoped workspace grants |
| Nova chat | Built-in chatbot reasoning, research, planning, and project-aware conversation | Separate conversation-turn contract; explicit transport and free-only billing |\n| Nova coding | Advanced implementation, debugging, architecture, patch review | Explicit Nova handoff contract; no assumed API entitlement |
| Test and verification | Unit, integration, E2E, security and artifact checks | Isolated execution only |
| Design and asset specialists | UI, graphics, 3D, audio/video and asset production | Typed asset scopes and review |
| Paired local worker | No-cost execution on a user-controlled machine | Paired identity, fixed capabilities, isolated runtime |

A specialist lane is not automatically trusted. Every lane receives only the context and capabilities needed for its task.

### 4.2 Nova Chat Lane contract

Nova Chat is distinct from Nova Coding. The built-in chatbot owns the user experience, durable transcript, conversation identity, project memory, and tool authorization. Nova Chat supplies conversational inference through an explicit provider adapter; it does not own or replace Apprentice's persistent state.

Each chat-turn assignment binds conversation, turn, optional project/workspace, owner identity, correlation and idempotency IDs; the exact user message; bounded typed context references; privacy classification; explicit secret and cross-project exclusions; context and response limits; transport mode; free-only billing; and expiry.

A result binds to the exact conversation and turn, records provider/model/transport provenance, references only context supplied in the assignment, and distinguishes completed, blocked, failed, and awaiting-input outcomes. Provider-reported output is not proof that a user saw it or that an external action occurred.

Cancellation is a durable control-plane event keyed by conversation and turn ID. The orchestrator must persist cancellation, stop dispatch where possible, discard late results after cancellation, and expose state across devices. Idempotency prevents reconnects or retries from duplicating a turn. Transcript order follows durable turn sequence, not provider completion order.

The schema is only a protocol boundary. It does not implement a live ChatGPT transport, tool execution, durable transcript integration, or cross-device continuity.

### 4.3 Nova Coding Lane contract

A Nova assignment is a versioned envelope containing:
- Task, project, owner, personal workspace, and authorized repository identity.
- Exact base commit or immutable workspace snapshot digest.
- Relevant files and bounded context references.
- Desired behavior, acceptance criteria, constraints, and non-goals.
- Permitted output format and patch size/file limits.
- Data classification and explicit prohibition on secrets.
- Task expiry, correlation ID, and idempotency key.

A Nova result contains:
- Assignment and base-revision identifiers.
- Unified diff or a set of proposed file changes.
- Explanation of design decisions and assumptions.
- Tests added or changed, commands run, exit codes, and logs.
- Known risks, incomplete work, and follow-up suggestions.
- Content digests for every returned artifact.

Apprentice validates the envelope, checks paths and patch scope, applies changes only inside the authorized workspace, then runs its own tests. Nova's self-reported test result is advisory until Apprentice or an independent verifier reproduces it.

### 4.4 Honest ChatGPT/Nova connectivity

A ChatGPT subscription does not grant Apprentice a callable ChatGPT API endpoint. This design must not pretend that the current ChatGPT conversation can be invoked as a background service.

Therefore the Nova lane has two explicit transport modes:

1. **Interactive handoff (zero additional inference cost):** Apprentice creates a signed, expiring task packet. Nova receives it through an explicitly connected ChatGPT/MCP or user-mediated handoff, returns a structured patch/result, and Apprentice validates and applies it. The UI clearly shows that this is an interactive handoff and may require Nova to be invoked by the user.
2. **Direct provider adapter (disabled by default):** an automated endpoint may be enabled only if an actually available, explicitly authorized $0 quota or local endpoint is verified. ChatGPT UI subscription access is not treated as API access. No paid API, paid fallback, or hidden metered call is permitted.

The adapter interface should be provider-neutral so a valid future transport can be added without changing task orchestration. Until a transport is configured and tested, the lane reports `unavailable` or `awaiting_handoff`; it must not fabricate a response or silently substitute another model.

### 4.5 MCP bridge directionality
### 4.6 Frink as an authorized external agent

Frink is a supported external agent client of Apprentice, not a privileged system operator and not a second source of project truth. It must use the same owner-authenticated, scope-limited interfaces as other connected clients.

- Frink may inspect explicitly authorized project context, retrieve assigned work, submit bounded results, and request review through the documented bridge.
- Every operation is bound to the owner, project, task, exact revision, expiry, and idempotency key. No direct database access, storage credentials, unrestricted filesystem paths, or ambient host execution.
- Frink's inference route is pool-only and free-only. Quota exhaustion or provider unavailability pauses work; there is no paid fallback or hidden alternate route.
- Frink remains quiet unless explicitly invoked or blocked on a decision, approval, or missing input. It must not generate unsolicited status chatter.
- Frink cannot approve its own work, expand an approved scope, merge to the protected branch, publish externally, deploy to production, change credentials, or spend money.
- Apprentice independently validates every submitted patch, artifact, test claim, and provenance record before accepting it.

The bridge is an integration contract, not evidence that a Frink transport is already connected. A live connection requires authenticated round-trip tests, revocation tests, and proof that the free-only policy is enforced at the execution boundary.


An Apprentice MCP server can expose narrowly scoped tools for an external Nova session to retrieve an assigned task, read authorized context, submit a patch, and request review. That enables Nova to work against Apprentice through a connected ChatGPT session.

This MCP server does not make Apprentice capable of calling ChatGPT. Proactive Apprentice-to-Nova calls require a separate provider transport. Both directions must use the same task IDs, scope checks, audit trail, and result contract.

## 5. Cross-device control center

Deliver one responsive web application, installable as a PWA where supported. Phone and PC use the same backend, project records, permissions, and event stream.

Core surfaces:
- **Chat:** persistent conversations, project context, attachments, model disclosure, and task initiation.
- **Projects:** brief, plan, task graph, progress, blockers, decisions, and acceptance criteria.
- **Live activity:** event timeline showing lane assignment, task start/finish, retries, worker heartbeat, test results, and errors.
- **Command controls:** pause, resume, cancel, retry, reprioritize, and redirect within granted scope.
- **Approvals:** exact action, target, payload summary, risk, actor, expiry, and approve/reject controls.
- **Workers and lanes:** connection state, capabilities, quota/cost state, active jobs, pause/revoke controls, and last-seen heartbeat.
- **Artifacts:** immutable versions, previews, downloads, provenance, validation status, and delivery actions.
- **Settings and security:** sessions, devices, notifications, data controls, model policy, quota limits, and audit history.

Mobile design requirements:
- Persistent bottom navigation or similarly thumb-accessible navigation.
- High-priority pause/stop and approval controls remain reachable.
- Task details and logs use progressive disclosure rather than tiny desktop tables.
- Long-running actions survive app backgrounding and reconnect through durable server state.
- Clear offline/stale status; never imply a command succeeded until the server confirms it.

Desktop may expose denser task graphs, diffs, logs, and multi-pane artifact previews without changing the underlying workflows.

## 6. Artifact registry and delivery

Every generated deliverable is a versioned artifact record, not an ephemeral chat attachment. Store:
- Artifact ID, project/run/task IDs, version, media type, filename, byte size, SHA-256 digest.
- Storage object reference and access-control scope.
- Source commit/snapshot and producing lane.
- Build recipe, dependency lock digest, toolchain/runtime versions where applicable.
- Validation suite, exact commands, results, and verifier provenance.
- Preview metadata, platform compatibility, and delivery status.

Artifacts are immutable after registration. New output creates a new version. Downloads and previews are authorized, short-lived where appropriate, and audited. Never expose storage credentials or unrestricted object-store URLs.

### 6.1 Type-aware handoff

| Deliverable | Handoff |
|---|---|
| Website/web app | Isolated preview URL or local package; production publish remains separately approved |
| PC software/game | Platform-specific build, runnable package, source and setup instructions |
| Android app/game | Installable package and source; signing keys remain user-controlled |
| iOS app | Source/build outputs and documented signing workflow; no claim of installability without valid signing |
| Image/3D asset | Preview, original file, editable/source assets where available |
| Audio/video | Browser playback preview and downloadable encoded master/source assets |

A "one-click" action may open a preview, launch a local app, or download an artifact. It must not bypass platform signing, operating-system prompts, security scans, or deployment approval.

### 6.2 Delivery into the Nova / ChatGPT conversation

The product must support a deliberate handoff of completed artifacts to the user's Nova conversation, while distinguishing what the platform can actually deliver:

1. **User-mediated attachment (baseline, always honest):** Apprentice presents the verified artifact in its Control Center with a download action and a compact handoff manifest. The user can attach that file or manifest to the active ChatGPT conversation. Apprentice must not claim that it has injected a file into a conversation when it has only created a download.
2. **Connected MCP artifact access (preferred when available):** expose narrowly scoped, read-only MCP tools that let an explicitly connected ChatGPT client list a user's completed deliverables, inspect a manifest, and retrieve a selected artifact through an authenticated, expiring download grant. Scope every request to the authenticated owner and selected project/artifact; audit reads and downloads; enforce size/type limits; never expose storage credentials or arbitrary filesystem paths. ChatGPT can then inspect and discuss the real artifact in the conversation.
3. **No assumed reverse-channel:** a normal Apprentice backend, public URL, ChatGPT subscription, or MCP server does not by itself let Apprentice push an attachment into this exact conversation. Do not claim automatic chat delivery unless a supported, authorized ChatGPT transport is connected and an end-to-end test proves the attachment is visible in the target conversation.

The handoff manifest must include artifact ID/version, filename, media type, byte size, SHA-256, source revision, acceptance status, test evidence references, and a short run/launch guide. Nova should independently inspect the artifact and evidence before calling it delivered. The original immutable artifact remains available in the registry regardless of whether the conversation handoff succeeds.

## 7. Quality gate and evidence

Acceptance is defined per deliverable type before execution. A generic gate may include:
1. Required files and artifact manifest exist.
2. File sizes, media types, hashes, and archive structure validate.
3. Source revision and build inputs are recorded.
4. Typecheck, lint, unit, integration, and relevant E2E checks run.
5. Security and dependency policy checks pass.
6. The actual output launches, renders, plays, installs, or otherwise behaves as specified in a suitable test environment.
7. Independent review findings are resolved or explicitly accepted.
8. The final report separates passed, failed, skipped, and unverified checks.

A successful compile is not proof of a working game, website, mobile package, video, or audio deliverable. The acceptance gate must test the delivered artifact itself.

No task may be marked delivered while a required gate is missing. A user may explicitly accept a documented limitation, but the system must preserve that exception in the acceptance record.

## 8. Security, permissions, and spend enforcement

- Authenticate every device and bind operations to the single owner, personal workspace, project, actor, and task.
- Enforce owner authorization in API routes, data access, queue claims, artifact access, and execution adapters. Do not remove database isolation or RLS until an owner-scoped replacement has been proved.
- Grants are short-lived, scoped to exact actions and resources, revocable, and auditable.
- High-impact actions require separate approval bound to the exact payload and target.
- Worker keys remain local; pairing is proof-of-possession; worker identity never grants workspace membership or approval authority.
- Execution occurs in a disposable isolated environment with network denied by default, no host credentials, resource limits, and bounded logs.
- Model/lane router checks provider billing class and live quota before every call. Only explicitly approved free/local routes are eligible. Exhaustion pauses or queues the task.
- No prompt, task packet, model output, patch, log, or artifact may contain credentials or private keys.
- User can pause or revoke a worker and stop a project from any authenticated device. Revocation is enforced server-side, not only in the browser.

## 9. Existing foundations versus remaining work

### Existing foundations in the repository (not equivalent to a complete product)
- Authenticated Apprentice chat and session persistence.
- Tenant/workspace context and authorization primitives.
- Project-plan generation and conversion into durable orchestration tasks.
- Durable orchestration/task graph and activity concepts.
- Autonomy authorization ADR and initial task/self-repair grants.
- Model catalog with free-quota disclosure and spend-policy primitives.
- Paired local worker registry, pairing, signed APIs, queue, execution grants, snapshot transfer, daemon, and OCI runner source.
- Initial bounded Nova Coding assignment/result schemas with task, tenant/workspace, base-snapshot, free-only billing, patch digest, and explicit path-scope validation; plus a separate Nova Chat assignment/result schema with conversation/turn identity, bounded context, response limits, free-only billing, and provenance checks. Both are protocol contracts only; no live Nova transport, dispatch, transcript integration, or end-to-end execution is yet wired.
- Artifact-related workspace snapshot and build tools.

### Material gaps to close
- The first durable project-run slice persists the brief, immutable plan snapshot, acceptance criteria, request key, and source revision with the task graph. An authenticated project-run read API, Control Center details panel, read-only chat retrieval tool, and explicit cancellation path are implemented. Cancellation revokes active task leases and task-status triggers append task activity. Run-level lifecycle events now have an append-only database ledger and authenticated project-detail read path. Approvals, pause/resume commands, artifact references, trusted actor attribution, and final acceptance records remain incomplete.
- A coherent chatbot-to-orchestrator command path and project-aware context across devices.
- Lane registry, typed lane protocol, router, per-lane budgets, and failure/retry policy.
- Nova Chat adapter, durable turn persistence/cancellation, and a working, explicitly configured transport.\n- Nova Coding task/result bridge and a working, explicitly configured transport.
- Complete local worker pairing CLI, host/runtime verification, and queue-to-result E2E on a real user-controlled machine.
- Durable artifact registry, preview service, packaging pipeline, and type-specific acceptance tests.
- Mobile-first project/worker/approval/artifact control surfaces and PWA installation/offline behavior.
- Notifications and reconnect-safe event delivery.
- Full permission-bypass and end-to-end acceptance testing.

## 10. Delivery sequence

### Stage 0: Stabilize the existing branch and finish the $0 provider foundation
- Fix regressions and obtain fresh CI and E2E evidence for the exact new head.
- Complete the Groq-first provider/quota phase and verify real provider calls only after owner-managed free-tier credentials and quota are configured.
- Suspend OpenRouter Nemotron; do not treat OpenRouter as an active route or fallback.
- Preserve the draft PR; no merge, production deployment, production migration, or paid inference.

### Stage 1: Simplify for the single-owner product
- Remove paid model billing/entitlement scaffolding and the unused auction/agent-market system after dependency proof.
- Keep only the minimal direct-delegation specialists: Architect and QA Reviewer.
- Map every tenant/RLS, storage, API, job, and worker dependency before converting the database and application to one owner and one personal workspace. No blind table drops and no weakening of database isolation.
- Remove organization/member/role UI and dead providers/routes/configuration only after replacements and exact-head acceptance exist.

### Stage 2: Establish the product contract
- Add versioned project-run and artifact domain contracts.
- Map current project plan, orchestration, workspace, chat, and worker records to those contracts.
- Define state transitions, event schema, lane protocol, Nova envelope, and acceptance manifest.
- Add contract tests and threat-model review before expanding execution capability.

### Stage 3: Build the integrated control plane

**Implemented foundation (not yet complete):**
- Persist project-run identity, brief, immutable plan snapshot, acceptance criteria, request key, source revision, and canonical SHA-256 request fingerprint atomically with the task graph.
- Make project-plan creation idempotent: an identical retry returns the original orchestration ID without duplicating tasks; reuse of the same key for a different plan is rejected. Existing requests are resolved before workspace execution-lock checks, so retrying an already-started project does not attempt to create a second run.
- Require the project-plan tool to carry a stable UUID request key across retries; the fingerprint covers plan metadata, policy, concurrency, and normalized task-graph content.
- Retrieve a project run through tenant/workspace-authorized server APIs and expose the saved brief/plan in the Control Center.
- Provide the built-in agent a read-only `get_durable_project_run` tool. It derives tenant, workspace, and user identity exclusively from the authenticated session, cannot mutate run state, and refuses to return project-confidential data unless the configured model route is local.
- Reuse the existing append-only task activity ledger and bounded activity API for task-level progress evidence.

**Remaining work:** implement run-level lifecycle events, approvals, pause/resume/cancel controls, artifact linkage, and final acceptance records.
- Extend the run-level event ledger with approvals, task/lane assignments, artifact references, and final acceptance results.
- Connect chat actions to the orchestrator through authorized server commands.
- Implement pause/resume/cancel and reconnect-safe event streaming.

### Stage 4: Implement lanes and Nova handoff
- Add typed lane registry/router and deterministic policy selection.
- Add the Nova Chat adapter and interactive conversational handoff with durable turn continuity, bounded context, provenance, and cancellation.\n- Add Nova Coding interactive handoff and MCP tools with bounded read/write scope.
- Add direct Nova provider transport only if a verified $0 route exists.
- Validate all returned patches before application and re-run tests independently.

### Stage 5: Artifact production and quality gate
- Implement immutable artifact storage and provenance.
- Add website, desktop, mobile, design, and media-specific validation manifests.
- Add previews and safe one-click local delivery.

### Stage 6: Mobile/desktop control center
- Complete responsive project, activity, worker, approval, artifact, and security surfaces.
- Add PWA installation, push/in-app notifications where available, and stale/offline states.
- Verify the same workflows at phone and desktop viewports.

### Stage 7: End-to-end acceptance
Run a real user brief through the entire system:
1. Start on a phone and refine the brief with the chatbot.
2. Approve a versioned specification and project plan.
3. Observe task decomposition and lane assignment.
4. Complete at least one coding task through Nova handoff.
5. Have Apprentice apply the patch and independently run tests.
6. Produce a working deliverable in an isolated environment.
7. Inspect a preview and download/launch the artifact from both phone and PC.
8. Pause, resume, redirect, and stop a run; verify durable state and audit records.
9. Verify zero unauthorized writes, zero paid calls, and no production publication.

## 11. Definition of done

The product is accepted only when a real user can:
- Sign in from a phone or PC and reach the same project state.
- Converse with the built-in assistant and create a versioned project brief.
- Start and control an end-to-end project run.
- See exactly which lane is doing what and why.
- Delegate a coding task through the Nova lane and receive a reviewable result.
- Verify that Apprentice independently applied and tested the result.
- Retrieve a real artifact with immutable provenance and type-appropriate validation.
- Preview, launch, install, or download the artifact with one clear action.
- Pause, resume, stop, and revoke workers from either device.
- See approvals, quota consumption, costs (which must remain zero out-of-pocket), and audit history.

Passing mocked UI journeys, unit tests, or a successful build alone does not satisfy this definition.
