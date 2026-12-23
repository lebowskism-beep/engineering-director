# ADR-0002: Execution Provider Portability

- Status: Proposed
- Date: 2026-12-22
- Owners: Engineering Director
- Supersedes: none

## Context

Engineering Director currently uses Vercel for the customer-facing Next.js application, Eve orchestration, and disposable project-code execution. Vercel remains useful for the application and orchestration, but execution-provider limits and deployment/API quotas should not determine the product's workspace lifecycle, concurrency model, or long-running coding capability.

The first portability increment introduces `ExecutionProvider` in `src/sandbox/execution-provider.ts`. Test execution, npm artifact bundle creation, and snapshot-backed offline installation now depend on that contract. The Vercel Sandbox SDK is contained in the Vercel adapter. No second provider is enabled yet.

## Decision

1. Keep Vercel for the current application, preview hosting, and Eve orchestration while it remains operationally useful.
2. Keep Neon Postgres as the application-owned source of truth for tenants, memberships, workspaces, approvals, operations, audit, and durable references.
3. Treat all execution infrastructure as replaceable behind `ExecutionProvider`. Provider-specific SDKs and credentials must not leak into agent tools or policy code.
4. Evaluate Fly Sprites 2 and Daytona as alternate execution adapters. Do not provision an account, create billable resources, or add its SDK until the security and operational evaluation is complete and the user explicitly authorizes any external account/credential setup.
5. Keep Fly Machines as a self-managed alternative if provider economics, isolation requirements, or portability favor operating our own execution control plane.
6. Keep E2B as a comparison candidate for pause/resume and sandbox lifecycle behavior, not as a selected provider.

## Candidate assessment

### Daytona: conditional candidate

Daytona documents isolated sandbox environments, including Firecracker-based VM sandboxes, filesystem and memory persistence, snapshot workflows, and per-sandbox outbound firewall controls. Its documented firewall option `networkBlockAll` can deny all outbound traffic on eligible organization tiers. The TypeScript SDK 2.x uses the `@daytona/sdk` package and the `daytona.v2` API namespace.

Published pay-as-you-go rates at the time of this ADR are $0.0504 per vCPU-hour, $0.0162 per GiB-hour of memory, and $0.000108 per GiB-hour of storage after the first five free GiB. The published page advertises $200 in free compute, but credit eligibility and account limits must be verified before relying on it.

**Blocking questions before implementation:**
- Confirm the exact VM sandbox creation parameters and that the selected organization tier permits explicit `networkBlockAll: true`.
- Prove the sandbox is a dedicated VM, not a shared-kernel container, for every untrusted-code execution path.
- Verify process/command timeout enforcement, cancellation, file-transfer limits, deletion semantics, snapshot behavior, and API idempotency.
- Establish organization-level and per-tenant quotas, concurrency limits, spend alarms, and hard spending controls.
- Confirm data location, retention, support, contractual terms, and the provider's treatment of uploaded source code.
- Verify the maximum disk and resource allocations needed for representative real repositories.

Official references:
- https://www.daytona.io/docs/en/sandboxes/
- https://www.daytona.io/docs/en/network-limits/
- https://www.daytona.io/docs/en/typescript-sdk/
- https://www.daytona.io/docs/snapshots
- https://www.daytona.io/pricing

### Fly Machines: self-managed control-plane candidate

Fly Machines use Firecracker microVMs and can be created or destroyed through an API. Persistent volumes are local to one machine/host, are not automatically replicated, and require explicit recovery/replication design. This option offers control over the execution protocol and deployment lifecycle, but Engineering Director would own more orchestration, scheduling, cleanup, security testing, and persistent-workspace operations.

Official references:
- https://fly.io/machines/
- https://fly.io/volumes/
- https://fly.io/pricing/

### E2B: managed sandbox comparison candidate

E2B supports pause/resume and sandbox persistence. Its documented Hobby tier has a one-hour maximum continuous runtime and ten concurrent sandboxes; Pro is published at $150/month with a 24-hour continuous runtime and higher concurrency. Network egress policy and exact plan limits must be validated before use.

Official references:
- https://docs.e2b.dev/billing
- https://docs.e2b.dev/sandbox/persistence

## Non-negotiable provider conformance requirements

An alternate provider must pass all of the following before it can receive production workloads:

- Dedicated VM/kernel isolation for untrusted code; container-only execution is insufficient for the current threat model.
- Outbound network deny-all enforced outside the guest and verified with positive and negative connectivity tests.
- No application, database, model-provider, GitHub, or tenant credentials injected into untrusted execution environments.
- Fresh disposable execution environments for test/install jobs, with bounded CPU, memory, disk, wall-clock time, process count, file count, transfer size, and output.
- Cancellation reaches the provider API and terminates the actual guest process/VM, not just the caller's wait.
- Cleanup is idempotent and independently reconcilable after caller interruption.
- Snapshot identifiers and artifact references are durable, tenant-scoped, immutable, and garbage-collectable.
- Workspace files are copied from a verified immutable snapshot; no host paths or sibling tenant workspaces are exposed.
- Concurrency and spend reservations are enforced before billable side effects.
- Fault-injection tests cover retries, timeout, cancellation, network denial, cleanup failure, stale leases, and snapshot consistency.

## Durable workspace storage

The connected Neon project `engineering-director-preview` is currently in region `aws-us-east-2`. A read-only bucket listing on 2026-12-23 returned no object-storage buckets on its sole `preview` branch. Do not assume that a private `engineering-workspaces` bucket or storage credential exists. Verify current plan entitlements and create a private bucket only after confirming that the selected configuration remains within the free tier.

This makes Neon Object Storage the preferred first durable file layer for workspace snapshots, immutable source bundles, and generated artifacts, while Postgres remains the metadata and authorization source of truth. The S3-compatible interface avoids coupling workspace persistence to Vercel or Daytona.

The server-only S3 adapter in `src/storage/neon-object-storage.ts` validates the configured branch endpoint, signs path-style SigV4 requests, enforces content-addressed tenant/workspace keys, bounds archives to 25 MB, propagates cancellation, and verifies SHA-256 on upload/download. The snapshot saga in `src/storage/workspace-snapshot-service.ts` reserves Postgres intent, checks for an existing immutable object before upload, downloads and verifies it, and commits metadata only after integrity checks. The approval-gated `checkpoint_workspace` tool captures registered workspace text files, checks source provenance and high-confidence secret patterns, and uses the durable workspace operation lease. These are code-level implementations only: no bucket is currently listed on the connected Preview branch, no storage credential is verified as configured, and no live PUT/GET test has passed.

The archive is a bounded gzip-compressed JSON envelope (not a tar archive) containing a canonical manifest, file digests, and trusted baseline metadata. Read-only inspection on 2026-12-23 found no object-storage bucket, no `app.schema_migrations` table, and no application tables on the connected `engineering-director-preview` project's `preview` branch. Therefore migration `0003_workspace_snapshots` is not verified as applied, and no live snapshot persistence is available. Restore, automated interrupted-operation reconciliation, and object garbage collection are not yet implemented. The Preview branch is currently unprotected; do not treat it as a production durability target.

Official references:
- https://neon.com/docs/storage/overview
- https://neon.com/docs/introduction/plans

## Consequences

- The initial provider-neutral contract is useful but does not itself remove Vercel as a runtime dependency. Vercel remains the only enabled provider until an alternate adapter is implemented and proven.
- Persistent user workspaces should ultimately be stored independently of disposable execution VMs. The database records ownership and revisions; object or volume storage holds durable workspace content; disposable VMs receive only bounded, immutable working snapshots.
- Provider-specific resource IDs must be stored as opaque references with provider identity and tenant ownership. Do not expose raw provider IDs to the model as authority.
- No migration is complete until a representative real repository can be inspected, edited, dependency-provisioned, tested, interrupted, resumed, and cleaned up with verified isolation and recoverable state.

## Preview storage branch maintenance (2026-12-22)

- The `engineering-director-preview` Neon project currently has one ready primary branch named `preview` in `aws-us-east-2`. It is unprotected. Read-only inspection on 2026-12-23 found no object-storage buckets; no customer data has been uploaded.
- The branch cannot be protected on the current Neon Free plan. Do not store irreplaceable user data there.
- The branch is a child of the Vercel Marketplace primary branch. Its dedicated `storage:read` + `storage:write` credential expires 2027-03-22 and is stored in encrypted Vercel Preview variables scoped to `feat/product-app`. It is not exposed to browser code or execution sandboxes and can be revoked independently.
- The application now contains the branch-bound S3 adapter, archive codec, Postgres snapshot lifecycle repository, persistence saga, and approval-gated checkpoint tool. Automated tests cover archive integrity/bounds, storage requests, lifecycle authorization, operation fencing, and uncertain upload handling.
- The migration's object-key constraint was corrected after CI exposed malformed SQL and a fixture-ordering issue. CI verifies the SQL against disposable PostgreSQL, but read-only inspection of the connected Preview project found no application schema or migration ledger; the migration is not verified as applied. No production schema was modified.
- No production branch, production bucket, production migration, or production deployment was modified. The Preview bucket and application schema are also absent in the currently connected Neon project. See https://neon.com/docs/storage/authentication.

## Daytona security and cost gate review (2026-12-23)

The current Daytona documentation sharpens the earlier open questions and changes the adoption decision:

- Daytona's current TypeScript SDK 2.x uses `@daytona/sdk` and the `daytona.v2` namespace for new integrations. The older `v0` namespace remains available for compatibility. Node.js 22.15+ is required; this repository uses Node 24, so the runtime version is compatible.
- Daytona documents its VM sandbox as a Firecracker microVM with its own guest kernel and virtualized hardware. This is a promising isolation primitive, but the exact API resource type and organization tier must be verified in a real conformance environment before any untrusted workload is admitted.
- The firewall documentation now states that Tier 1 and Tier 2 organization network restrictions cannot be overridden at sandbox level and retain access to essential services. Per-sandbox `networkBlockAll: true` is configurable only on Tier 3 and Tier 4. This means a free/low-tier Daytona account is not currently proven to meet this project's strict deny-all requirement.
- Daytona's limits page lists a $500 top-up for Tier 3 and a $2,000 top-up every 30 days for Tier 4. These are material financial gates, not an assumed free feature. The public pricing page separately advertises a Starter plan with $200 one-time compute credits and no required credit card, but those credits do not remove the Tier 1/2 network-policy restriction.
- No Daytona account, API key, sandbox, credit top-up, paid plan, or workload has been created or authorized.

**Decision update:** Daytona remains a technical candidate, not an approved implementation target. Do not add its SDK or create resources until the user explicitly approves an account and any required financial commitment, and a controlled test proves the exact Firecracker VM mode, externally enforced deny-all egress, command cancellation, bounded resources, snapshot lifecycle, deletion, and auditability.

The next no-cost engineering step is to finish the Fly Sprites 2 adapter design and compare its limitations with a self-managed Firecracker control plane. The Sprites 2 proof remains gated on explicit account/token authorization; no resources are provisioned. Do not substitute guest-controlled firewall rules for a host/provider-enforced boundary.

Current documentation reviewed:
- https://www.daytona.io/docs/typescript-sdk/
- https://www.daytona.io/docs/en/network-limits/
- https://www.daytona.io/docs/en/limits/
- https://www.daytona.com/pricing
- https://www.daytona.io/docs/sandboxes

## Eve session-sandbox provider boundary (2026-12-23)

The repository has two distinct sandbox integrations, and migrating only one does not complete the Vercel exit:

1. **Disposable execution provider** — `src/sandbox/execution-provider.ts` is the application-owned contract used for isolated test execution, npm artifact creation, and snapshot-backed offline installation. It creates short-lived disposable environments and returns opaque provider snapshot IDs.
2. **Eve session workspace provider** — `agent/sandbox.ts` currently selects Eve's `VercelSandbox.environment()` for hosted agent sessions. This is the longer-lived per-session workspace used by agent tools between turns. It is a separate lifecycle and API contract.

The pinned Eve 1.24.0 package is verified to export `defineSandboxProvider`, `SandboxConnection`, `SandboxSessionContext`, and `SandboxSessionGoneError` from the public `eve/sandbox/provider` entry point. The release source is commit `8ffca21` (eve@1.24.0). The custom-provider contract therefore exists in the app's actual locked version; no Eve upgrade is required to implement the adapter.

**Required design for the Eve adapter:**
- Use the Eve session ID only as a namespaced, opaque provider identity. Tenant ownership and authorization remain in the application database and Eve auth layer.
- Implement start as a provider-side idempotent upsert so concurrent or cross-process opens cannot create duplicate machines for one Eve session.
- Persist only versioned, non-secret provider state in Eve's durable session state; resolve remote resource IDs server-side and verify ownership before every operation.
- Implement resume without silently recreating a missing machine; report the provider's session-gone condition so recovery is explicit and auditable.
- Implement idle stop while preserving the durable workspace, and idempotent end/delete cleanup with a reconciliation path for interrupted requests.
- Keep application credentials outside the guest. Use the same immutable workspace snapshot/provenance controls and strict file/path/transfer bounds as the existing application tools.
- Prove external network denial at the provider/host boundary. Do not rely on firewall rules that guest-controlled root can modify.
- Add contract and fault-injection tests for duplicate starts, cross-process resume, expired/missing VMs, cancellation, stop/resume, deletion, stale state, tenant isolation, and cleanup retries.

This custom provider seam is confirmed from the pinned Eve source, but no adapter or provider resource has been created. Daytona is not yet approved because its current documented strict per-sandbox `networkBlockAll` control requires Tier 3/4; see the review above.

## Fly Sprites 2 candidate review (2026-12-23)

Fly Sprites 2 is now the strongest candidate for a controlled no-cost technical evaluation, ahead of generic Fly Machines and alongside Daytona:

- Sprites 2 is documented as a persistent hardware-isolated Linux VM backed by a dedicated microVM, with a durable root disk, sleep/wake, checkpoints, forks, and per-second usage billing.
- Its egress policy is enforced on the host outside the Sprite. A single `{"domain":"*","action":"deny"}` rule blocks outbound internet access, and the documentation explicitly states that guest code cannot bypass the host-enforced policy. This is a much closer match to the required deny-all boundary than relying on guest firewall rules.
- Sprites 2 currently runs only in Virginia (`iad`). The documentation states it is not yet covered by Fly's SOC 2 report or EU data-processing terms. This is a production compliance and data-residency gate that must be revisited before customer source code is placed there.
- Free plan limits are three Sprites total and one organization user. The account page advertises a $1 welcome credit without a card; the recurring $5 monthly Free-plan usage requires a card. Developer is listed at $0/month plus usage and allows 100 running Sprites. Usage is metered: CPU $0.0385/CPU-hour, memory $0.021875/GB-hour, hot storage $0.50/GiB-month while awake, cold storage $0.02/GiB-month. No budget, account, card, or API token has been created or authorized.
- Sprites 2's JavaScript SDK supports create/manage, command execution, file writes, and network policies. Several file API methods (read/list/move/copy/delete/metadata) currently return 409; the docs recommend using command execution for these operations. This creates adapter work and must be tested for safe path handling, bounded streaming, and cancellation before selection.
- The Sprites 2 API requires the `Sprites-Api-Version: 2026-12-01` header. Its SDK supports API version 2 with JavaScript SDK 0.3.0 or newer. No SDK has been added to the repository.

**Evaluation order:** Prefer a one-Sprite, non-customer-data proof of concept if the user authorizes creating a Fly account/token. Test host-enforced deny-all with both ordinary HTTP and raw TCP/UDP attempts, VM isolation identity, create/exec/write/read/delete, sleep/wake, checkpoint/restore, API retries, and cleanup after caller interruption. No customer repository or secrets may be used in this first test.

**Selection remains conditional:** Sprites 2 is not yet a production-approved provider. Its compliance gap, US-only region, file-API limitations, quotas, and real cancellation/cleanup semantics must be resolved. Do not create an account, add credentials, or provision a Sprite without explicit user authorization.

Official references:
- https://docs.fly.io/sprites
- https://docs.fly.io/sprites/sprites-2/overview
- https://docs.fly.io/sprites/sprites-2/egress-policies
- https://docs.fly.io/sprites/sprites-2/sdks
- https://fly.io/pricing?view=full

## Fly Sprites Eve integration review (2026-12-23)

Fly publishes an Eve adapter, `@flydotio/sprites-eve`, at source commit `6a03f338792c6f93176f7823213278cb4a9e7518`. It targets Eve 1.x and provides a useful implementation reference for session naming, checkpoint templates, file transfer over exec, and the `SandboxConnection` contract. It is explicitly marked prototype by its README.

**It must not be adopted unchanged for untrusted code.** The provider creates or forks a Sprite first and applies the requested egress policy afterward. Its own README documents that a process crash between those operations leaves the Sprite unrestricted. The implementation also applies policy only when the Sprite was newly created; an existing Sprite found after an interrupted start is not revalidated. This is a fail-open recovery path, not an acceptable isolation guarantee.

A safer create sequence appears possible through the Sprites 2 API:

1. Create the Sprite with `start: false`, leaving compute stopped.
2. Apply the host-enforced deny-all policy while the Sprite is stopped.
3. Read the policy back and require an exact deny-all result.
4. Only then allow any command execution that can wake the Sprite.
5. On every resume/start, verify the stored Sprite identity and policy before returning a usable connection. A missing or mismatched resource fails closed and enters cleanup/reconciliation.

The public create API documents `start: false`, but the current JavaScript SDK `CreateSpriteOptions` does not expose that field. A hardened adapter would therefore need a small raw-API create operation or an upstream SDK change. This sequence is a design hypothesis until tested against a real Sprite; no account or resource exists.

Additional implementation constraints from the current SDK and Sprites 2 documentation:

- Use JavaScript SDK 0.3.0 or newer and Node.js 24 or newer.
- Do not use the SDK's filesystem read/list/move/copy/delete methods on Sprites 2; those operations currently return 409. The Fly Eve prototype uses bounded command execution for file I/O instead.
- Avoid `execFileHTTP` for streamed or high-volume output. The SDK documents ambiguous frame boundaries in that HTTP protocol and recommends WebSocket-based `exec` or `execFile`.
- The SDK's command API supports AbortSignal and timeout, but cancellation must be tested to prove the remote process actually stops.
- The Fly Eve prototype's template path uses checkpoint/fork. Fork limits and template retention must be accounted for, and old template Sprites need explicit garbage collection.
- The egress policy is host-enforced and guest code cannot modify it. No rules means unrestricted internet access, so policy verification must be mandatory rather than relying on provider defaults.

**Decision:** Keep Fly Sprites 2 as the leading no-cost evaluation candidate, but do not install `@fly/sprites` or `@flydotio/sprites-eve` yet. First complete the static threat-model review and adapter contract. Any live proof requires explicit authorization to create/use a Fly account and API token. The proof must use no customer repository or secrets, must set policy before start, and must test process interruption between every lifecycle operation.

Official references:
- https://docs.fly.io/sprites/integrations/vercel-eve
- https://github.com/superfly/sprites-eve
- https://docs.fly.io/sprites/api/2026-12-01/sprites/create-a-sprite
- https://docs.fly.io/sprites/api/2026-12-01/network-policy/replace-the-network-policy
- https://docs.fly.io/sprites/sprites-2/egress-policies
- https://docs.fly.io/sprites/sprites-2/sdks
- https://github.com/superfly/sprites-js

## Vercel AI Gateway exit path (2026-12-23)

The exact locked Eve 1.24.0 release supports direct AI SDK model instances. Its `agent.ts` configuration accepts either a Gateway model ID string or a model instance; strings route through Vercel AI Gateway, while direct instances call the provider. Eve also ships `openai()` from `eve/models/openai` and `anthropic()` from `eve/models/anthropic`, so the current OpenAI/Anthropic model choices do not require adding separate AI SDK provider packages.

The current `agent/agent.ts` dynamic selector returns the model ID string from `src/ai/model-catalog.ts`. That means ordinary agent turns are currently Gateway-routed. The first migration can preserve the existing allowlisted model IDs and switch the dynamic selector to return a direct Eve provider model instance for the selected provider. The dynamic selection API supports returning a model instance or a selection object, so no Eve upgrade is required.

**Required migration controls:**
- Map each allowlisted model ID to an explicit provider helper and provider-native model ID. Never pass a user/model-supplied provider name or arbitrary model ID directly to a provider factory.
- Resolve provider credentials only from server-side secrets. Eve's direct helpers read `OPENAI_API_KEY` and `ANTHROPIC_API_KEY`; those credentials are not currently provisioned by this migration and must not be copied from a Vercel AI Gateway key.
- Supply verified context-window metadata for direct models. Gateway catalog lookup will no longer supply the context window for model instances.
- Audit every model invocation surface, not only the root turn model: compaction, subagents, dynamic subagents, `auto()` choices/fallbacks, approval decision models, and any `agent({ models })` option. Eve documents that some decision-model defaults still route through AI Gateway even when the main turn model is direct.
- Add provider contract tests for tool calling, streaming, cancellation, token usage, context compaction, model-specific reasoning configuration, and credential failure behavior.
- Keep provider routing and model allowlists centralized in application code. Do not make provider selection a user-controlled URL or arbitrary endpoint.

**Decision:** Direct OpenAI/Anthropic model instances are the preferred Vercel AI Gateway replacement path for the current model catalog. This removes the Gateway dependency for each verified direct model without forking Eve. Do not claim the AI Gateway exit complete until every model surface is audited and live direct-provider calls are tested with explicitly authorized provider credentials.

Official references:
- https://github.com/vercel/eve/blob/8ffca21/docs/agent-config.md
- https://github.com/vercel/eve/blob/8ffca21/packages/eve/src/public/models/openai/index.ts
- https://github.com/vercel/eve/blob/8ffca21/packages/eve/src/public/models/anthropic/index.ts

**Current implementation checkpoint:** `agent/lib/direct-models.ts` maps the reviewed IDs to Eve's direct provider helpers and explicit context sizes: GPT-5.4 mini (400,000), GPT-5.5 (1,050,000), and Claude Sonnet 5.5 maps Gateway slug `anthropic/claude-sonnet-5.5` to native API ID `claude-sonnet-5-5` (1,000,000). `agent/agent.ts` uses this mapping only when `ENGINEERING_DIRECT_MODEL_ROUTING=direct`; the unset/default path remains the current Gateway string. Unit tests verify provider/model identity, context-window values, and exact feature-flag activation. `.env.example` documents the server-only API-key requirements. No provider key has been added, no direct call has been made, and the flag remains off by default.

Official model references:
- https://developers.openai.com/api/docs/models/gpt-5.4-mini
- https://developers.openai.com/api/docs/models/gpt-5.5
- https://platform.claude.com/docs/en/models/sonnet-5-5/overview

## Hardened Sprites 2 control-plane prototype (2026-12-23)

A server-side control-plane module now implements the security-critical provisioning order without requiring a Fly account or SDK dependency:

1. Derive a deterministic provider name from the Eve session ID and application namespace using SHA-256; the raw session ID is not sent as the Sprite name.
2. Create with `start: false`, an application ownership label, a deterministic `external_group_id`, and bounded initial resource/idle settings.
3. On a deterministic-name conflict, inspect the existing resource and require the exact external ownership identity. Never adopt an arbitrary pre-existing resource.
4. Read the network policy. If it is not the exact single-rule deny-all policy, stop a running/warm Sprite and verify it is stopped before changing policy.
5. Apply deny-all, read it back, and refuse to start if it does not match exactly.
6. Start only after policy verification, then verify resource identity/status and read back the policy again. If policy drift is detected during startup, stop and fail closed.
7. Stop/delete operations require a deterministic Engineering Director ownership identity, and are idempotent when the resource is absent.

The module uses an injected fetch and the versioned Sprites 2 HTTP API. Unit tests cover stopped creation ordering, policy rejection, name-collision ownership, and post-start policy drift. This is a control-plane prototype, **not yet an Eve `SandboxConnection` implementation**. It does not yet implement exec WebSocket streams, file semantics, cross-process state persistence, concurrency/fault injection, or real-provider validation. Do not enable it or claim Vercel sandbox replacement complete.

API references:
- https://docs.fly.io/sprites/api/2026-12-01/sprites/create-a-sprite
- https://docs.fly.io/sprites/sprites-2/egress-policies
- https://docs.fly.io/sprites/api/2026-12-01/sprites/start-a-sprite
- https://docs.fly.io/sprites/api/2026-12-01/sprites/stop-a-sprite

### Sprites exec-session durability constraint (2026-12-23)

The current Sprites 2 WebSocket protocol supports stdout/stderr as framed binary messages and process exit status as a separate frame. A disconnected exec session can be reattached with its session ID and an output byte offset, but only for 30 seconds after the last socket disconnect; after that, the command is ended. This is materially weaker than assuming an indefinitely durable remote process.

The Eve connection adapter must therefore:
- Keep the WebSocket attached for the full process lifetime during normal operation.
- Persist the provider exec-session ID and output offset in recoverable state.
- Reattach immediately after transient disconnects and prove replay is byte-correct without duplicate or missing output.
- Treat loss of the 30-second reattach window as a process-lost condition, not a successful resume.
- Test worker crash/restart, token expiry (WebSocket close code 1008), Sprite restart (1012), and transient disconnect (1013).
- Use the WebSocket framed protocol for exact byte streams; the HTTP exec endpoint replaces invalid UTF-8 unless base64 output encoding is explicitly selected, and its command timeout is capped at 10 minutes.

This creates a required recovery-window test before Sprites can be accepted as Eve's durable session sandbox.

## Vercel OIDC removal decision (2026-12-23)

The exact locked Eve 1.24.0 Next.js adapter supports the self-hosted architecture used here: Next.js rewrites the public Eve route to the separately running local Eve service namespace. The application channel already authenticates caller Bearer tokens with Neon Managed Auth, and the self-hosted path forwards the original Authorization header. `agent/channels/eve.ts` adds `vercelOidc()` only when `VERCEL === "1"`, as a compatibility path for the legacy Vercel output-service caller.

**Decision:** Do not introduce a second service-authentication scheme for self-hosting. Once the Vercel runtime/output-service route is removed, delete the conditional `vercelOidc()` branch and import. Keep Neon Managed Auth as the user/client authentication boundary and keep the separately gated CI restart bearer test-only. Do not remove the compatibility branch while any Vercel runtime still serves the agent.

The remaining Vercel-specific pieces are therefore deployment/runtime compatibility, not a missing auth protocol: remove the Vercel runtime, then remove its conditional OIDC verifier in the same verified cutover.

## Authoritative Preview state correction (2026-12-23)

This section supersedes earlier environment-state statements in this ADR where they conflict with the live read-only inspection recorded here.

- The connected Neon project is `engineering-director-preview`, with its isolated `preview` branch in `aws-us-east-2`.
- The private `engineering-workspaces` Object Storage bucket **exists** on that branch. It was observed empty at the latest inspection. Earlier statements in this ADR saying that no bucket exists are stale.
- The application schema is **not** present: the latest catalog inspection found no `app` schema, `app.schema_migrations` ledger, or application tables. Application migrations have not been applied to this Preview database. Earlier statements implying migration application or live snapshot persistence are stale.
- The current Vercel Preview environment-variable listing for `feat/android-native-client-final` returned no variables. The branch-scoped storage credential is therefore not verified as wired into the application runtime. Earlier claims that it is stored in Vercel Preview variables are stale.
- No live storage PUT/GET/read-back/integrity/cleanup test has passed. Bucket existence alone does not establish runtime connectivity or storage readiness.
- No migration, storage write, deployment, or production change was performed as part of this inspection.

The bucket's existence and the absence of application migrations are separate facts. Do not infer one from the other. Before a live acceptance test, independently verify the exact Preview branch, current free-tier entitlement/quota, runtime credential wiring, and rollback boundary.

## Sprites adapter implementation status (2026-12-23)

This section supersedes earlier statements in this ADR that describe the Sprites work as only a control-plane prototype or say that no Eve adapter exists.

- An Eve 1.x session-sandbox provider adapter now exists at `agent/providers/sprites-sandbox.ts`. It implements the pinned Eve `defineSandboxProvider` contract and is selectable through the explicit `ENGINEERING_DIRECTOR_SANDBOX_PROVIDER=sprites` setting.
- The adapter uses the raw Sprites 2 control plane in `src/sandbox/sprites/control-plane.ts`, the WebSocket exec connector, durable exec registry/reattachment adapter, and bounded workspace filesystem adapter. Unit and fault-oriented tests exist for the control plane, exec protocol, WebSocket connector, filesystem, and process adapter.
- This is a **session workspace provider**, not a replacement for the separate disposable execution provider in `src/sandbox/execution-provider.ts`. Isolated project test execution, npm bundle creation, and snapshot-backed offline installation still use the Vercel disposable microVM adapter. Vercel execution independence is therefore not complete.
- The Sprites adapter's `prepare` path currently rejects non-empty prepared templates and explicitly does not transfer seed files. It cannot yet satisfy the full workspace lifecycle contract for arbitrary pre-populated workspaces.
- No Fly account/token/resource has been provisioned or live-tested. Host-enforced egress, create/stop/delete behavior, remote cancellation, reconnect/replay, quotas, billing, data retention, and compliance remain unverified against the real provider. Sprites must remain opt-in and blocked from customer workloads until these gates pass.
- The adapter is not evidence of a free deployment path: Sprites usage is metered, and no paid usage or account setup is authorized by this implementation.

Accordingly, the accurate status is: **session-provider adapter implemented and unit-tested; live-provider acceptance outstanding; disposable execution-provider portability not implemented.**
