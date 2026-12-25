# ADR-0006: Open-source dependency and service portability policy

- Status: Accepted
- Date: 2026-12-24
- Scope: Engineering Director application, agent runtime, execution infrastructure, authentication, data, inference, and delivery.

## Decision

Prefer dependencies and infrastructure that are open-source, self-hostable, standards-based, and replaceable. When a proprietary or hosted dependency has a viable open-source alternative that preserves or improves security, reliability, product capability, and total operating cost, Engineering Director should migrate to the alternative.

Do not equate an open-source client SDK with an open-source service. Assess both independently.

Do not replace a mature component merely to satisfy a license preference if the alternative materially weakens the threat model, correctness, reliability, operability, or user experience. In those cases, isolate the dependency behind a narrow adapter, preserve data portability, and maintain a tested exit path.

No production migration, paid resource creation, credential rotation, account change, or deployment is authorized by this ADR.

## Classification rules

Every material dependency must be classified along these independent dimensions:

1. Source/license: open source, source-available, or proprietary; record the exact license at the pinned version.
2. Service control: self-hostable, managed open-source service, or proprietary hosted service.
3. Portability: standards-based interface, adapter boundary, or vendor-specific protocol.
4. Data custody: export format, data location, backup/restore, retention, and exit costs.
5. Operational constraints: quotas, rate limits, concurrency, duration, region, pricing, and plan gates.
6. Security: isolation guarantees, credential exposure, tenancy, network policy, auditability, and incident response.
7. Migration cost: compatibility, feature parity, data migration, rollback, and ongoing maintenance.

## Initial dependency and service inventory

This inventory is based on the repository's direct dependencies and current architecture. It is a first-pass assessment, not a complete transitive Software Bill of Materials (SBOM). Exact license and vulnerability reports must be generated from the frozen lockfile before release.

| Component | Current dependency/service | Source and control classification | Limitation or lock-in | Decision |
|---|---|---|---|---|
| Agent framework | `eve@1.24.0` | Apache-2.0; public source at `vercel/eve` | Open-source framework, but tightly integrated with its runtime, channels, workflows, and sandbox provider interfaces. | Retain for now. Keep application domain logic and execution interfaces independent. Evaluate framework portability and self-hosted deployment before making it a permanent platform dependency. |
| Disposable code execution | `@vercel/sandbox@5.4.1` | Apache-2.0; public source at `vercel/sandbox` | The SDK is open-source, but the current provider adapter creates Vercel-hosted Firecracker microVMs and depends on Vercel account, runtime, quotas, and pricing. | Do not misclassify the SDK as closed source. Retain only as one adapter. Implement and test an independently operated Firecracker/Kata-compatible provider before Vercel becomes optional. Preserve microVM isolation; Docker-only execution is not an acceptable replacement for untrusted code. |
| Application hosting | Vercel-hosted Next.js deployment | Next.js and React are open-source; hosting/control plane is proprietary managed service. | Deployment, environment management, edge/runtime behavior, quotas, and preview workflows are platform-specific. | Keep current Preview delivery stable. Maintain portable Node/Next build and standard HTTP interfaces. Evaluate self-hosted Next.js on a generic container platform as a tested deployment target. |
| Agent orchestration | `eve` runtime and Vercel deployment | Open-source framework; hosted operation may be platform-dependent. | Agent persistence, channel behavior, workflow execution, scheduling, and deployment assumptions need explicit portability tests. | Retain while building a portability test suite. Do not replace with another agent framework without proving workflow durability, event streaming, human approval, tool execution, and recovery parity. |
| Primary database | `@neondatabase/serverless@1.2.2`, PostgreSQL | PostgreSQL is open-source; Neon client is public and standards-based; Neon hosting/control plane is managed. | Branching, autoscaling, quotas, storage, backup/restore, and branch protection depend on Neon plans and service. | Keep PostgreSQL as the canonical data model. Ensure migrations and queries run on stock PostgreSQL. Keep Neon-specific connection and storage adapters isolated. Add a tested dump/restore and alternate-Postgres recovery procedure. |
| Authentication | `@neon/auth@0.9.0`, Neon Managed Better Auth | Underlying Better Auth is MIT-licensed; Neon runs a managed auth service. | Hosted auth server, Neon-specific issuer/JWKS/OAuth resource configuration, service availability and plan limits. The application currently verifies Neon token profiles and depends on Neon OAuth behavior. | Highest-priority managed-service exit candidate. Implement a self-hosted Better Auth adapter with PostgreSQL before removing Neon Auth. Preserve session security, OAuth/OIDC behavior, token verification, tenant binding, account recovery, and mobile flows. No cutover until dual-provider conformance and migration tests pass. |
| Database workflow persistence | `@workflow/world-postgres@5.8.1` | Public package; verify exact package license and supported Postgres implementations. | Tied to the Eve workflow persistence interface; database compatibility and migration lifecycle must be proven. | Retain provisionally. Test against stock PostgreSQL, not only Neon. Do not replace until durable workflow replay, leases, cancellation, and restart recovery are proven. |
| Model abstraction | `ai@7.1.15`, `@ai-sdk/openai-compatible@3.0.111` | Public SDKs; provider adapters are replaceable. | Hosted inference providers remain separate metered services with their own policies, data handling, model availability, and pricing. | Retain the open-source abstraction. Prefer standard OpenAI-compatible APIs, explicit provider adapters, no hidden fallback, and local/self-hosted inference where practical. |
| Model inference | OpenRouter, Groq, other hosted model endpoints | Hosted services; model licenses vary independently. | Provider pricing, quotas, retention, model availability, routing, and policy are outside the application. | Keep behind model provider adapters. Support self-hosted vLLM/SGLang/Ollama-compatible endpoints and direct model hosts. Never call a model open-source solely because its weights are downloadable. |
| OAuth callback bridge | Render-hosted service | Application source can be self-hosted; Render control plane is managed. | Service availability, deployment, environment configuration, and quotas depend on Render. | Move callback handling into the primary application or a portable small Node service when redirect and cookie behavior is proven equivalent. Retain only as a temporary adapter. |
| Object storage | S3-compatible Neon Object Storage adapter | S3 protocol is portable; Neon storage service is managed. | Endpoint, credential issuance, branch binding, quotas, and storage lifecycle depend on Neon. | Keep the S3-compatible application adapter. Test against MinIO or another S3-compatible implementation. Use content-addressed objects and portable metadata so the bucket provider can change. |
| UI and runtime libraries | Next.js, React, Zod, jose, undici, tar, semver, just-bash, TypeScript, Vitest | Public packages with permissive/open-source licenses; exact pinned versions require lockfile audit. | Framework versions and platform APIs can create indirect hosting constraints; individual packages can have maintenance/security issues. | Retain where maintained and necessary. Replace only on concrete license, security, maintenance, or portability grounds. Prefer platform standards over proprietary extensions. |

## Required replacement priorities

### Priority 1: self-hosted authentication

Neon Managed Better Auth is the clearest example of an open-source foundation delivered as a proprietary managed control plane. Better Auth itself is MIT-licensed and supports self-hosting.

Implement a provider-neutral authentication boundary and a self-hosted Better Auth provider using the existing PostgreSQL database. The implementation must include:
- Email/password or passwordless sign-in as currently supported by product requirements.
- OAuth/OIDC providers, callback validation, PKCE/state/nonce, and mobile deep-link behavior.
- Secure cookie/session rotation, revocation, expiry, CSRF and origin protections.
- JWKS/token verification and explicit issuer/audience validation.
- Account linking, recovery, deletion, and session management.
- Tenant and workspace selection bound to the authenticated principal.
- Migration/rollback strategy for existing Neon Auth users and sessions, including a verified user identity mapping. Never copy password hashes or secrets unless the source and destination formats and security implications are explicitly verified.
- Tests proving cross-tenant isolation and token replay resistance.

Do not remove Neon Auth or switch the Preview login provider until the self-hosted implementation passes the same authentication conformance suite and a migration/rollback rehearsal.

### Priority 2: independently operated microVM execution

The existing Vercel Sandbox SDK is open-source, but the service is not a self-hosted drop-in. Build a second execution provider against an independently operated Firecracker or Kata-based control plane.

Candidates include Firecracker directly, Kata Containers, and gVisor where its threat model is sufficient. For untrusted arbitrary code, the accepted baseline remains a dedicated guest kernel/microVM. A shared-kernel Docker container alone does not meet the current execution policy.

Requirements:
- Enforce deny-all egress outside the guest and test positive/negative connectivity.
- Per-task VM and workspace isolation, bounded resources, wall-clock, process count, file count, and output.
- No application or provider secrets in the guest.
- Durable immutable snapshots outside the VM.
- Idempotent create, stop, delete, and reconciliation.
- Provider-enforced spend/concurrency reservation before billable work.
- Fault injection and cross-tenant isolation tests.
- A real Preview task before selecting a default provider.

### Priority 3: portable application and workflow hosting

Keep the Next.js application and Eve agent framework, but test them outside Vercel. Identify and isolate any Vercel-specific runtime APIs, environment variables, deployment assumptions, and workflow services. A successful local build is not proof of production portability; the target must pass session streaming, background workflow durability, cancellation, scheduled work, and restart recovery tests.

### Priority 4: portable Postgres and object storage

Keep PostgreSQL as the source of truth. Neon is not the database engine; it is the managed provider. Preserve compatibility with stock PostgreSQL and test migrations, queries, transaction isolation, advisory locks, JSON/array behavior, connection pooling, and workflow persistence against an alternate PostgreSQL instance.

Keep the S3 adapter provider-neutral and add a MinIO integration test for upload, download, checksum, tenant scoping, retention, and recovery.

### Priority 5: inference portability

Retain open model SDKs and the existing provider abstraction. Add compatibility tests for a self-hosted OpenAI-compatible inference server. Keep provider/model selection explicit, with no automatic fallback, and preserve provider-side hard spend limits for hosted services.

## Implementation controls

- Generate a direct and transitive SBOM from the exact frozen lockfile, including licenses, package source URLs, package integrity, known vulnerabilities, and maintenance status.
- Pin versions and use lockfile integrity. Avoid unreviewed floating versions for runtime dependencies.
- Add a dependency review gate to CI for disallowed licenses, unmaintained critical packages, known critical vulnerabilities, and unexpected new hosted service dependencies.
- Require an ADR for every new proprietary hosted service or platform-specific SDK.
- Require a tested export and exit plan for every managed data service.
- Keep secrets, provider SDKs, and provider-specific IDs out of browser code and agent-visible tool arguments.
- Maintain provider conformance suites so an alternative can be tested without changing application policy.
- Never weaken security or data integrity to achieve a nominally open-source stack.

## Acceptance criteria

The product is not considered vendor-independent until:
1. Authentication can run on self-hosted Better Auth with PostgreSQL and all required OAuth/mobile/tenant flows pass.
2. At least one independently operated microVM provider passes the execution isolation and lifecycle suite.
3. The application can be deployed to a generic Node/container host without source changes beyond documented environment configuration.
4. PostgreSQL data can be exported and restored to stock PostgreSQL with verified row counts, constraints, indexes, and workflow recovery.
5. Workspace objects can be copied between S3-compatible providers with verified integrity and tenant isolation.
6. Model inference can target a self-hosted OpenAI-compatible server.
7. A full end-to-end task can sign in, create a workspace, execute in the isolated VM, return a validated diff, and preserve audit history without Vercel or Neon service dependencies.

## References

- Eve source and Apache-2.0 license: https://github.com/vercel/eve
- Vercel Sandbox source and Apache-2.0 license: https://github.com/vercel/sandbox
- Better Auth source and MIT license: https://github.com/better-auth/better-auth
- Neon Managed Better Auth overview: https://neon.com/auth
- PostgreSQL license and project: https://www.postgresql.org/about/licence/
- Firecracker: https://github.com/firecracker-microvm/firecracker
- Kata Containers: https://github.com/kata-containers/kata-containers
- gVisor: https://github.com/google/gvisor
- MinIO: https://github.com/minio/minio
- OpenAI-compatible inference server (vLLM): https://github.com/vllm-project/vllm
- OpenHands SDK and Agent Server: https://github.com/OpenHands/software-agent-sdk
