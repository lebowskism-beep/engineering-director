# Fully Working Release Candidate (FWRC)

## Release definition

A Fully Working Release Candidate is a build whose critical end-to-end product workflows have been demonstrated to work in the intended runtime, whose release risks have been addressed, and whose remaining limitations are documented accurately.

A passing build, typecheck, unit-test suite, or feature implementation is not sufficient by itself. A capability is not accepted merely because its code exists or because a mocked test passes.

**Release rule:** every critical acceptance gate below must pass with recorded evidence before the project is called an FWRC. A blocked or unverified critical gate means the candidate is not yet an FWRC.

## Critical acceptance gates

### 1. Build and code quality
- [ ] Platform CI passes on the exact candidate commit.
- [ ] Android CI passes on the exact same candidate commit.
- [ ] Typecheck, unit tests, migration checks, application builds, runtime checks, and recovery tests required by CI pass.
- [ ] The tested commit SHA is recorded with the evidence.

### 2. Authentication and session lifecycle
- [ ] Web sign-in and sign-out work against the authorized Preview environment.
- [ ] Android sign-in and sign-out work on a physical device.
- [ ] Browser session restoration works after reload and browser restart.
- [ ] Android secure session restoration works after app restart.
- [ ] Access-token refresh and refresh-token rotation work.
- [ ] Expired, revoked, and invalid sessions fail safely and provide a recoverable sign-in path.
- [ ] Cross-origin OAuth redirects and callback handling work on the actual configured domains and device.

### 3. Core product workflows
- [ ] Create, list, select, switch, and archive workspaces.
- [ ] Start a chat and receive streamed model output.
- [ ] Execute an agent task through the real configured runtime.
- [ ] Exercise task orchestration, dependency handling, approvals, cancellation, and terminal states.
- [ ] Restore a session and its authoritative transcript after reload or restart.
- [ ] Verify workspace archival cannot race with or destroy active work.

### 4. Persistence and recovery
- [ ] Application database operations succeed against the isolated Preview database.
- [ ] Tenant and project memory persist, retrieve, and enforce scope correctly.
- [ ] Durable workflows survive process restart and recover from expired worker leases.
- [ ] Task claims and completion use lease fencing so stale workers cannot overwrite newer results.
- [ ] Recovery, retry, cancellation, output replay, and idempotency are exercised across real process boundaries.
- [ ] Backup/checkpoint and restore procedures are demonstrated, not merely documented.

### 5. Object storage
- [ ] Upload an actual workspace snapshot/archive to the configured private bucket.
- [ ] Read it back and verify byte-for-byte integrity and immutable-key digest.
- [ ] Verify metadata/HEAD behavior.
- [ ] Delete the object and verify it is absent.
- [ ] Exercise size limits, malformed responses, interrupted transfers, and cleanup.
- [ ] Confirm tenant/workspace isolation and least-privilege storage credentials.

### 6. Model routing and billing policy
- [ ] Free-provider-only policy is enforced by the server, not only by UI configuration.
- [ ] Paid providers and paid model routes require explicit authorization.
- [ ] Provider failures never silently switch to a paid route.
- [ ] Provider unavailability, rate limits, timeouts, and malformed responses fail safely.
- [ ] Provider selection, model identity, and cost/usage evidence are observable without logging secrets or unnecessary prompt content.
- [ ] Any local-model route is tested on the declared supported hardware/runtime.

### 7. Security and tenant isolation
- [ ] Tenant ownership, membership, role changes, and revocation are tested against live Preview.
- [ ] Cross-tenant access is denied across APIs, chats, sessions, workspaces, memory, artifacts, storage, and execution resources.
- [ ] Sensitive operations enforce server-side authorization and approval.
- [ ] Secret handling, OAuth callbacks, token storage, cache headers, and error responses pass security review.
- [ ] No secrets or private credentials are embedded in distributed artifacts or logs.
- [ ] Independent security review findings are resolved or explicitly accepted before release.

### 8. Android client
- [ ] The APK installs and launches on a physical supported Android device.
- [ ] Sign-in, session restoration, workspace selection, chat, streaming, approvals, interruption, and sign-out work on-device.
- [ ] APK manifest permissions are reviewed and limited to actual requirements.
- [ ] The embedded JavaScript bundle and environment configuration are verified.
- [ ] Verified Android App Links work for the production-intended domain and callback path.
- [ ] Release signing is configured and the signing certificate/fingerprint is independently verified.
- [ ] Artifact integrity, provenance, versioning, installation, update, and revocation procedures are documented and tested.

### 9. Operations and release safety
- [ ] Preview environment variables and service bindings are verified against the intended isolated resources.
- [ ] Free-tier usage and quota headroom are checked for every shared service that could incur limits or overages.
- [ ] Migration target, ordering, backup/checkpoint, and recovery boundary are verified.
- [ ] Preview rollback is demonstrated and the restored service is tested.
- [ ] Provider provisioning, execution isolation, cleanup, and operational recovery are accepted.
- [ ] Production remains untouched until a separate explicit release authorization and production readiness review.

### 10. Documentation and handoff
- [ ] Setup, supported platforms, prerequisites, and environment configuration match the actual implementation.
- [ ] Operator procedures cover deployment, migration, backup/restore, rollback, incident recovery, and credential rotation.
- [ ] Known limitations and deferred capabilities are explicit.
- [ ] Private distribution, recipient access, update, signing, and revocation procedures match the actual release model.
- [ ] Evidence and instructions refer to the exact candidate commit and artifacts.

## Evidence requirements

For each gate, record:
- candidate commit SHA;
- test or procedure identifier;
- execution date;
- environment and relevant version information;
- result: **passed**, **failed**, **blocked**, or **not run**;
- durable evidence such as CI run, test report, sanitized log, artifact digest, or device acceptance record;
- known limitations or follow-up actions.

Use these distinctions:
- **Implemented:** source code exists.
- **Unit/integration tested:** automated tests pass within their stated scope.
- **CI verified:** the named workflow passed on the exact commit.
- **Live accepted:** the real service or device workflow passed in the intended environment.
- **Release accepted:** all critical gates pass and evidence is recorded.

Do not promote a lower evidence level into a higher one. In particular, do not describe mocked provider calls as live provider acceptance, source-level authorization review as tenant-isolation acceptance, or a debug APK build as physical-device or signed-release acceptance.

## Current status policy

The checklist is intentionally a gate, not a progress score. A critical item marked blocked or not run prevents FWRC designation. Optional features explicitly declared out of release scope may remain deferred, but they must be documented and must not undermine a critical workflow or security boundary.
