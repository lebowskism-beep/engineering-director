# Workspace Checkpoint Restore Design

Status: proposed design; implementation not complete.

## Goal

Restore one authenticated workspace to the exact contents and trusted source-baseline metadata of a previously committed checkpoint. The restore is destructive and must require explicit human approval. It must never write to GitHub or another repository remote.

## Security and correctness invariants

1. Derive tenant, user, workspace, and session identity only from the verified Eve caller context. Never accept these identifiers from model arguments.
2. Require an active workspace membership with write permission. Viewers are denied.
3. Bind approval to the exact checkpoint ID, archive SHA-256, manifest SHA-256, canonical repository, current durable workspace revision, and current session revision. Any mismatch requires fresh approval.
4. Refuse restore while another operation is active, while a lease is expired, or while the workspace is quarantined.
5. Load the committed checkpoint through the server-only storage adapter. Verify object size, archive digest, manifest digest, repository identity, revision, file count, paths, per-file hashes, and source-baseline provenance before changing the sandbox.
6. Enforce the existing 400-file, 20 MB aggregate content, 100 KB per-file, and 25 MB archive limits. Reject path traversal, reserved paths, case-fold collisions, sensitive paths, and high-confidence secrets.
7. Never overwrite an unregistered file. Preserve untracked files or refuse the restore if they make the target ambiguous.
8. Every write and delete must be scoped beneath the selected repository directory. Use Eve's sandbox file APIs, not host filesystem access or model-authored shell commands.
9. Use a durable operation claim, actor-bound idempotency key, lease renewal, and fencing token. A stale worker must not continue after losing its lease.
10. If completion cannot be proven, quarantine the workspace and leave durable reconciliation evidence. Never report success based only on an in-memory write.

## Proposed workflow

### 1. Read-only preflight

- Resolve the canonical repository from the authenticated workspace.
- Read the current durable revision and session-local revision.
- Retrieve the selected committed checkpoint metadata.
- Download and fully decode the archive through the server-only storage adapter.
- Validate every path, file size, content digest, manifest entry, and baseline record.
- Compare the target checkpoint with the current registered workspace file set.
- Produce an approval summary with the checkpoint identity, source revision, current revision, files to add/replace/remove, total bytes, and any preserved untracked files.

### 2. Approval and operation claim

- Require an explicit approval for this exact preflight result.
- Claim a dedicated `workspace_restore` operation with a payload hash that includes the checkpoint ID and both expected revisions.
- Re-check tenant membership, workspace status, repository identity, checkpoint status, durable revision, and the active fencing token after the claim.
- Renew the lease before each external side effect and before finalization.

### 3. Durable rollback point

Before changing files, persist and verify a safety snapshot of the current workspace under the restore operation. This protects against process interruption after partial filesystem mutation. The safety snapshot must be linked to the restore operation and audited separately from the requested target checkpoint.

If the safety snapshot cannot be uploaded, read back, hash-verified, and committed, stop without changing workspace files.

### 4. Apply the restore

- Capture the exact current contents and registration metadata needed for rollback.
- Revalidate the target archive immediately before mutation.
- Write the complete validated target file set using bounded sandbox APIs.
- Remove only registered workspace files absent from the target checkpoint. Do not recursively delete the repository directory.
- Restore the trusted file index and immutable source-baseline metadata from the verified manifest.
- Verify every restored file by reading it back and comparing its SHA-256 and size.
- Preserve unrelated/untracked files; if safe preservation cannot be guaranteed, refuse before the first write.

### 5. Finalize

- In one database transaction, verify the active fencing token and lease, increment the durable workspace revision, restore the checkpoint's source-commit baseline, write an audit event, and complete the operation.
- Advance the session-local revision and replace its file/baseline indexes only after the sandbox contents are verified.
- Keep the safety snapshot available as the immediate rollback point.
- Return a result that identifies the restored checkpoint, safety checkpoint, file counts, and new durable revision.

## Failure and recovery behavior

- Before the first mutation: fail without changing the workspace.
- During writes or deletes: attempt rollback from the captured current state while the lease remains valid.
- If rollback succeeds: mark the restore operation failed and leave the workspace usable.
- If rollback fails, the process is interrupted, or the lease is lost: quarantine the workspace and retain the safety checkpoint plus operation record for explicit reconciliation.
- Do not automatically unquarantine or garbage-collect objects until reconciliation proves which state is authoritative.

## Required tests

- Approval binds to the exact checkpoint and expected revisions; stale approval is rejected.
- Cross-tenant, wrong-workspace, viewer, revoked-member, and wrong-repository attempts are denied.
- Missing, corrupt, oversized, wrong-repository, malformed, secret-bearing, and path-colliding archives are rejected before mutation.
- Existing unregistered files are preserved or cause a fail-closed refusal.
- Add, replace, and delete sets are correct.
- Partial batch writes, failed deletes, failed read-back, lease expiry, database commit failure, and process interruption trigger rollback or quarantine.
- A stale fencing token cannot write, delete, finalize, or unquarantine.
- Idempotent retries return the existing result or an explicit reconciliation state without duplicate side effects.
- PostgreSQL/Neon concurrency and hosted sandbox fault-injection tests complement unit tests.

## Implementation boundary

The current code provides committed-checkpoint metadata lookup and a read-only archive-loading/verification service. It does not yet implement the destructive restore tool, safety snapshot, workspace file-set replacement, operation reconciliation, unquarantine, or garbage collection. These remain release gates.
