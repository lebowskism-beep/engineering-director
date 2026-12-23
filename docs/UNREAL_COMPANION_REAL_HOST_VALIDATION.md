# Unreal Companion Real-Host Validation Runbook

Status: prepared for a controlled local-development validation. Do not treat this runbook as evidence that a real host has already been tested.

## Scope and safety

This runbook validates only the read-only `project:discover` operation:

1. Pair one local companion device.
2. Register one user-selected local `.uproject`.
3. Grant that device the `project:discover` capability for the registered project.
4. Queue and execute one discovery command.
5. Verify the signed metadata-only result and command history.
6. Revoke the grant/device and verify that further work is rejected.

Use a local development server or an explicitly designated non-production test environment. No deployment, paid service, hosted compute, or billing change is required. Do not test with projects containing sensitive source or assets. The companion must not be given write, build, shell, Editor, or general filesystem permissions.

## Prerequisites

- A running Engineering Director development server with the Unreal bridge migrations applied.
- An owner/admin account in a disposable test tenant.
- A paired-device management panel and a project inventory entry.
- A local Unreal project containing a valid `.uproject` descriptor.
- A supported Rust toolchain and the platform's OS credential-store service.
- A private workstation account. Windows native root file identity is implemented and covered by CI, but Windows registry ACL verification remains outstanding. Do not use a shared or untrusted Windows profile for this validation.

The current transport requires outbound HTTPS for non-loopback server origins. Loopback development origins may use HTTP where the companion URL validator permits it.

## Build and automated test

From the repository root:

```sh
cargo fmt --all --manifest-path apps/unreal-companion/Cargo.toml -- --check
cargo test --manifest-path apps/unreal-companion/Cargo.toml
cargo build --release --manifest-path apps/unreal-companion/Cargo.toml
```

The release executable is named `ed-unreal-companion` and is produced under `apps/unreal-companion/target/release/`.

The automated loopback integration test exercises a signed poll, a queued discovery command, local descriptor inspection, and signed metadata-only result submission. It also asserts that the absolute local project path is absent from the outbound result.

## Pair a device

1. Open the Unreal Companion panel in the test tenant and create a one-time pairing session.
2. Copy the complete one-time pairing JSON. Treat it as a secret and do not paste it into logs, tickets, or chat.
3. Run:

   ```sh
   cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- pair --server-url <server-origin>
   ```

4. Paste the one-time JSON into the hidden-input prompt.
5. Record the returned device ID from the terminal and confirm that the device appears in the tenant's device inventory.

If the server registered the device but the client did not receive the response, inspect the device inventory before retrying. Use the documented `recover --session-id <session-id> --device-id <device-id>` path only when the server-side pairing is confirmed.

## Register one local project

Use an explicit local descriptor path. The path is a local CLI argument and must never be supplied by the remote agent.

```sh
cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- register-project \
  --server-url <server-origin> \
  --device-id <device-uuid> \
  --project-file "<absolute-local-path>/SampleGame.uproject"
```

Confirm that the server project inventory contains the new project display name and opaque project ID. Confirm that the companion's local registry can list and revalidate the project:

```sh
cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- list-projects
cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- inspect-project \
  --project-id <project-uuid> \
  --device-id <device-uuid>
```

For an existing Windows registration created before native root file identity was captured, the companion fails closed until the local link is refreshed. Use the local-only unlink and link commands below; this does not delete the server project record or revoke its grant:

```sh
cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- unlink-project \
  --project-id <project-uuid> \
  --device-id <device-uuid>

cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- link-project \
  --project-id <project-uuid> \
  --device-id <device-uuid> \
  --tenant-id <tenant-uuid> \
  --project-file "<absolute-local-path>/SampleGame.uproject"
```

The canonical local root and descriptor contents must remain on the device.

## Grant and execute discovery

1. In the owner/admin project inventory, grant only `project:discover` to the paired device for this project.
2. Queue one discovery command from the project panel.
3. Execute exactly one command:

   ```sh
   cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- run-pending-once \
     --server-url <server-origin> \
     --device-id <device-uuid>
   ```

4. Confirm that the terminal reports the command as completed.
5. Confirm that the project panel shows the command as completed and displays only the bounded metadata report: display name, descriptor file version, engine association, module names, and plugin names.
6. Confirm that the device's last-seen time advances after authenticated polling.

For continuous operation, use:

```sh
cargo run --release --manifest-path apps/unreal-companion/Cargo.toml -- poll \
  --server-url <server-origin> \
  --device-id <device-uuid> \
  --interval-seconds 5
```

Stop the loop with Ctrl+C. The companion polls over outbound HTTPS; this is not a persistent push connection.

## Revocation and recovery checks

Perform these checks in the disposable test tenant:

- **Grant revocation:** revoke the project's `project:discover` grant. A subsequent poll must not deliver a new command for that grant. A result submitted after revocation must be rejected.
- **Device revocation:** revoke the paired device. Subsequent signed polling must be rejected, and the device must stop appearing active.
- **Command cancellation:** queue a command, cancel it from the project panel while pending or claimed, and confirm the command history reports cancellation. The result endpoint must not accept a completion for the cancelled command.
- **Lease recovery:** queue a command, start polling, then stop the process after it is claimed but before completion. After the lease expires, restart the companion and confirm the command can be retried within its command expiry and attempt limit.
- **Process restart:** restart the companion and verify that the OS credential and local project registry remain available. Do not copy private keys into files or environment variables.
- **Expired command:** allow a queued command to pass its server expiry and confirm it is not executed.

Record the command IDs, device ID, project ID, timestamps, and observed states. Do not record pairing secrets, private keys, local absolute paths, descriptor contents, or source files.

## Acceptance criteria

The read-only host-validation milestone is accepted only when all of the following are true:

- Pairing and key recovery work on the target OS using its native credential store.
- The local project is explicitly selected and revalidated before each discovery operation.
- Polling and result submission use valid Ed25519 signatures, tenant/device binding, bounded expiry, and replay protection.
- Only the exact active project/device grant can authorize discovery.
- Grant revocation, device revocation, cancellation, lease expiry, retry, and restart behavior match the checks above.
- Server-visible results contain metadata only. No absolute local path, descriptor body, source code, shell command, or arbitrary process request crosses the bridge.
- CI passes for the target platform, and a real local host test is recorded separately from automated CI.

This milestone does not authorize source-file access, project mutation, Unreal Editor automation, Blueprint or `.uasset` authoring, builds, play-testing, profiling, or packaging. Each requires a separate typed operation, capability, approval boundary, and recovery design.
