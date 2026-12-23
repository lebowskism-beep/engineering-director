# Unreal Local Project Registration

Status: the TypeScript registration service boundary and tests are implemented. The native Rust companion has an explicit CLI-based local project registry with durable per-user persistence and a signed HTTPS command poll/result path for `project:discover`. A graphical desktop picker, packaged installers, persistent push/IPC transport, and real-host end-to-end verification are not implemented.

## Registration contract

`registerSelectedLocalUnrealProject` in `src/unreal/local-project-registration.ts` accepts two injected dependencies:

- A picker callback supplied by the trusted local companion UI. It returns a selected project root and a selected `.uproject` descriptor, or `null` when cancelled.
- A registry store with an atomic `insertIfAbsent` operation.

The remote agent must never call the picker with a path argument or provide either path itself. The native host owns the picker interaction and passes the result to this service only after explicit local user selection.

## Validation performed

1. Require absolute paths from the picker adapter.
2. Require the selected root to be a real directory, then canonicalize it with `realpath`.
3. Require the selected descriptor to be lexically contained beneath the canonical root and end in `.uproject`.
4. Pass the descriptor through `readLocalUnrealProject`, which rejects a symlinked root and descriptor, independently validates path components, checks containment, applies inventory limits, and reads the descriptor in bounded chunks with before/after file identity and size checks.
5. Generate a random opaque project UUID and capture root device/inode identity metadata.
6. Recheck the selected root's device/inode identity after inspection, then insert through an atomic store operation. Duplicate roots and storage failures do not produce a successful registration.

The service does not write files or execute processes.

## Persistence requirements

A production store adapter must:

- Persist registrations only in a per-user companion data directory with restrictive OS permissions.
- Use atomic writes or a transactional database and enforce uniqueness for canonical roots.
- Validate record schema and root identity when loading records.
- Treat missing, corrupt, or inaccessible storage as unavailable. Never silently create an empty registry and imply that prior registrations remain active.
- Support explicit project revocation and credential revocation before exposing project operations.

The TypeScript service still uses an injected store interface and does not itself provide durable persistence. Separately, the native Rust companion implements a versioned JSON registry in the per-user application data directory. It uses bounded reads, an inter-process lock, atomic replacement, and restrictive Unix directory/file permissions. On Windows it relies on the inherited LocalAppData profile ACL; explicit ACL verification is outstanding. Unix root device/inode identity is captured and rechecked. Windows root volume serial and file index are captured and rechecked through a handle opened with reparse-point following disabled.

## Security boundary

This module is not a desktop application, OS sandbox, pairing protocol, or transport. It does not protect against a fully compromised local OS account. The picker callback is a trust boundary: production wiring must originate from a native file-picker UI, not from a web page, model tool, or remotely supplied request.

The registration service is not yet connected to the server-side capability-grant tables. The native companion can register metadata with the server and then link the server-issued project ID to the explicitly selected local descriptor. The local canonical path remains on the device and is never sent to the server. The recovery command verifies that the requested tenant matches the tenant bound to the paired device. This local link does not itself grant capabilities. An owner/admin must separately grant `project:discover`; the companion then revalidates the local descriptor for an approved command and submits only a signed metadata-only report.

## Verification

The unit tests cover successful selection, picker cancellation, descriptor path escape, symlinked roots and descriptors, duplicate registration, persistence failure, malformed picker paths, successful revalidation, and rejection after root replacement. CI run `51378303464` passed all 26 steps on the bounded-reader and root-revalidation implementation, including typecheck, unit tests, application builds, OAuth verification, self-hosted smoke tests, durable Workflow evaluation, and process-restart recovery.


## Revalidation before reuse

The service also exports `verifyRegisteredLocalUnrealProject`. Before each local operation, callers should reload a registration from the trusted local store and invoke this verifier rather than treating a prior successful check as a permanent grant.

The verifier checks the canonical root path, directory type, device and inode identity captured at registration, and re-runs the bounded project reader. It checks root identity again after inspection and rejects a replaced or redirected root and unavailable/invalid project descriptors. This detects common root replacement and symlink changes, but does not eliminate filesystem time-of-check/time-of-use races. A native companion still needs OS-level isolation and should open/use project resources through the constrained reader/provider rather than trusting cached paths.

Additional tests cover successful revalidation and rejection after the registered root is deleted and recreated.


## Native companion registry

The Rust companion provides these local commands:

- `register-project`: inspect a selected local `.uproject`, register only its bounded display metadata with the server, then persist the server-issued project ID and local canonical root.
- `link-project`: recover the local mapping after a successful server registration when local persistence did not complete. The supplied tenant must match the paired device's OS-keychain tenant binding.
- `list-projects`: list local mappings.
- `inspect-project`: revalidate the saved root identity and project descriptor before reporting the mapping as valid.
- `unlink-project`: remove only the local mapping. It does not delete server metadata or revoke server-side grants.

The local registry uses schema version 1, a 4 MiB document limit, a 1,000-project limit, a five-second inter-process lock wait, and atomic file replacement. It refuses to overwrite malformed or unsupported registry data. The current implementation does not eliminate filesystem time-of-check/time-of-use races and is not an OS sandbox. Windows native root file identity is implemented; explicit Windows ACL verification remains outstanding.

The native Rust descriptor validator rejects a symlink at the selected project root and at the `.uproject` descriptor itself. It permits symlinked ancestor components in the user-supplied path, then canonicalizes the descriptor and stores its canonical parent as the project root. Do not describe this as rejecting every symlink path component. The canonicalization and subsequent file open are separate filesystem operations, so this is not race-free against concurrent local filesystem replacement.


## Queue-driven local discovery

The companion supports two queue execution modes:

- `run-pending-once`: perform one signed poll, process at most one queued `project:discover` command, and submit a signed result.
- `poll`: continuously poll at a configurable 1-to-60-second interval, use bounded retry backoff, and stop cleanly on Ctrl+C.

The server returns only opaque command, project, and grant identifiers, the allowlisted operation, lease expiry, and attempt number. The companion resolves the project ID only through its local registry, revalidates the root and descriptor, and returns a bounded display-name report or sanitized failure code. The result endpoint rechecks the active grant and unexpired command lease before persisting completion. No absolute local path, descriptor contents, source files, shell command, or arbitrary process request is sent to the companion or accepted in a result.

Linux and Windows companion formatting, tests, Clippy, and release builds have passed in CI. macOS is not included in the current automated companion CI matrix, and installation/operation on real hosts remain unverified. This does not provide general filesystem access, build/test execution, or Unreal Editor automation.
