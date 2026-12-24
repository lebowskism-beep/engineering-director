# Workspace Checkpoint Restore Design

Status: partially implemented (2026-12-22). The first safe restore increment is implemented and CI-verified. It restores only into an empty session workspace. The destructive non-empty replacement workflow below remains proposed and is not implemented.

## Goal

Restore one authenticated workspace to the exact contents and trusted source-baseline metadata of a previously committed checkpoint. Restore requires explicit human approval and must never write to GitHub or another repository remote.

## Implemented behavior

- The restore_workspace_checkpoint tool is available only in the hosted runtime and requires Eve human approval.
- The approval binds the request to the canonical repository, checkpoint ID, checkpoint workspace revision, session-local revision, and expected durable workspace revision.
- Tenant, user, and workspace identity come from the verified Eve caller context. The tool rejects viewers and rechecks the durable workspace state after approval and after acquiring its fenced operation.
- The storage service loads only the latest committed checkpoint for the selected tenant/workspace and verifies object size, archive SHA-256, manifest SHA-256, repository identity, workspace revision, file count, paths, per-file hashes, and baseline provenance.
- Restore refuses a non-empty registered workspace and independently measures the sandbox directory to ensure it contains no files. It never overwrites existing files.
- The tool enforces the snapshot bounds, path validation, sensitive-path and high-confidence-secret checks, workspace capacity, and tracking capacity.
- Files are written through Eve's sandbox file API and read back before being registered. Immutable source-baseline metadata is restored from the verified manifest.
- The operation uses the durable workspace operation claim, actor-bound idempotency, lease renewal, fencing, and atomic completion/revision update.
- No GitHub write or repository-remote mutation occurs.

## Security and correctness invariants

1. Derive tenant, user, workspace, and session identity only from the verified Eve caller context. Never accept these identifiers from model arguments.
2. Require active workspace membership with write permission. Viewers are denied.
3. Bind approval to the checkpoint ID and revision, canonical repository, current durable workspace revision, and current session revision. Re-read and cryptographically verify the immutable archive after the operation claim. Any mismatch requires fresh approval.
4. Refuse restore while another operation is active, while a lease is expired, or while the workspace is quarantined.
5. Verify object size, archive digest, manifest digest, repository identity, revision, file count, paths, per-file hashes, and source-baseline provenance before changing the sandbox.
6. Enforce the existing 400-file, 20 MB aggregate content, 100 KB per-file, and 25 MB archive limits. Reject path traversal, reserved paths, case-fold collisions, sensitive paths, and high-confidence secrets.
7. Never overwrite an unregistered file. The current first increment refuses any non-empty target workspace.
8. Scope every file operation beneath the selected repository directory. Use Eve's sandbox file APIs, not host filesystem access or model-authored shell commands.
9. Use a durable operation claim, actor-bound idempotency key, lease renewal, and fencing token. A stale worker must not continue after losing its lease.
10. If completion cannot be proven, do not report success. Preserve durable operation evidence and require reconciliation.

## Current first-increment workflow

### 1. Approval and operation claim

- Read the session-local and durable workspace revisions.
- Require explicit human approval for the exact checkpoint ID/revision, repository, and expected revisions.
- Claim a dedicated workspace_restore operation with a payload hash that includes the checkpoint ID and both expected revisions.
- Re-check tenant membership, workspace status, repository identity, checkpoint status, durable revision, and the active fencing token after the claim.

### 2. Read-only archive verification

- Load the latest committed checkpoint through the server-only storage adapter while the restore operation owns the lease.
- Verify the archive and manifest, all file contents, paths, secret checks, and source-baseline metadata before the first write.
- Confirm both the registered workspace index and actual sandbox directory are empty.
- Preflight file count and aggregate byte capacity.

### 3. Apply and verify

- Write each validated file through the sandbox file API.
- Read every file back and compare exact content before registering it.
- Restore trusted file-index and immutable source-baseline metadata.
- Renew the operation lease during long file batches and before finalization.
- Complete the durable operation only after every file passes read-back verification.

## Known failure behavior and remaining work

- Before the first mutation, a failure marks the operation failed and leaves the workspace unchanged.
- After the first mutation, the current implementation does not attempt an unsafe best-effort rollback. If a later write/read-back/finalization fails, the operation remains unresolved; lease expiry causes the durable workspace to be quarantined. The session may contain partial files and requires explicit recovery.
- There is no durable pre-restore safety checkpoint, non-empty workspace replacement, rollback, interrupted-operation reconciler, unquarantine workflow, or orphan-object garbage collector.
- The current tool restores into an empty session workspace only. It does not delete files, replace files, or merge with existing workspace contents.
- Do not automatically unquarantine or garbage-collect objects until reconciliation proves which state is authoritative.

## Next implementation sequence

1. Add a durable safety checkpoint of the current workspace and verify its object and metadata before any destructive mutation.
2. Add a preflight file-set diff for add/replace/remove operations. Preserve untracked files or fail before mutation; never recursively delete the repository directory.
3. Implement bounded writes and deletes scoped to validated registered paths, with per-file read-back verification.
4. Add rollback from the safety checkpoint while the fencing lease remains valid. If rollback or lease validity cannot be proven, quarantine and retain reconciliation evidence.
5. Add an idempotent reconciliation worker for interrupted restore and snapshot intents, with explicit operator-visible outcomes.
6. Add guarded unquarantine and reference-aware orphan-object garbage collection only after state reconciliation is proven.

## Required tests

- Approval binds to checkpoint ID/revision and expected durable/session revisions; stale approval is rejected.
- Cross-tenant, wrong-workspace, viewer, revoked-member, and wrong-repository attempts are denied.
- Missing, corrupt, oversized, wrong-repository, malformed, secret-bearing, and path-colliding archives are rejected before mutation.
- The current empty-workspace gate rejects both registered files and files found by actual sandbox measurement.
- Every successful write is read back before registration and operation completion.
- Partial writes, failed deletes, failed read-back, lease expiry, database commit failure, and process interruption trigger rollback or quarantine.
- A stale fencing token cannot write, delete, finalize, or unquarantine.
- Idempotent retries return the existing result or an explicit reconciliation state without duplicate side effects.
- PostgreSQL/Neon concurrency and hosted sandbox fault-injection tests complement unit tests.

## Verification boundary

The first empty-workspace restore increment is covered by unit tests and the latest full CI workflow. It has not been exercised through a live hosted Eve approval flow, live Neon Object Storage, or a real browser session. The SigV4 signing correction is committed and CI-verified, but the corrected storage path still needs a fresh Preview deployment and live upload/download verification.
