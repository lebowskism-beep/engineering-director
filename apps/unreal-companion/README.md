# Engineering Director Unreal Companion

This package provides native device pairing, private-key storage, explicit local project registration, and a persistent per-user project registry. Live companion transport and Unreal Editor integration remain outstanding.

## Requirements

- Rust 1.75 or later.
- Windows Credential Manager, macOS Keychain, or a running Linux Secret Service (for example, GNOME Keyring or KWallet). macOS support is newly added and remains provisional until the macOS CI job passes.
- On Linux build hosts: `libdbus-1-dev` and `pkg-config`.

There is deliberately no plaintext-file fallback when the operating-system credential store is unavailable.

## Pairing

1. In Engineering Director, open the Unreal companion devices panel and start pairing. This action is available to tenant owners/admins and creates a five-minute session.
2. Copy the one-time pairing JSON from the panel. The secret is held only in the current page state and is not stored in local storage.
3. Run:

   ```sh
   cargo run --release -- pair --server-url https://your-engineering-director-origin
   ```

4. Paste the JSON at the hidden terminal prompt. The payload is not accepted as a command-line argument, so it is not exposed in shell history or process arguments.
5. The companion generates an Ed25519 identity locally, proves possession of its private key, and submits the one-time claim without a user access token.
6. On success, the private key is stored in the platform credential store under the registered device identity.

The companion rejects remote plain HTTP, URL credentials, URL paths, query strings, fragments, expired payloads, malformed UUIDs, and non-canonical secret/challenge encodings. Redirects are disabled for the pairing request.

## Local project registration

After pairing, register a local Unreal project using its descriptor:

```sh
ed-unreal-companion register-project \
  --server-url https://your-engineering-director-origin \
  --device-id <paired-device-id> \
  --project-file "/path/to/MyGame/MyGame.uproject"
```

The selected path is an explicit local CLI argument. The companion rejects a symbolic-link project root or descriptor, requires a regular `.uproject` file, limits descriptor inspection to 1 MiB, and validates the JSON structure. It canonicalizes the selected descriptor and project root; symlinked ancestor components are resolved to their canonical target rather than rejected. This is path validation, not a race-free filesystem sandbox. It derives the display name from the descriptor filename.

The signed request sends the tenant/device identity, short-lived request envelope, nonce, signature, and display name. It does **not** send the local filesystem path or descriptor contents. The server stores opaque project metadata only.

If the network request fails after it may have reached the server, check the Engineering Director project inventory before retrying. A retry creates a new registration request.

After successful registration, the server-issued project ID and local canonical project root are stored in a per-user registry. The root path remains local. The registry uses a versioned schema, bounded reads, an inter-process lock, atomic replacement, and restrictive Unix directory/file permissions. On Windows it relies on the inherited LocalAppData profile ACL; explicit ACL verification is not yet implemented. On Unix, device/inode identity is captured and rechecked before project inspection. On Windows, canonical-path and descriptor revalidation are currently used without a native file-ID check.

List and inspect local registrations:

```sh
ed-unreal-companion list-projects
ed-unreal-companion inspect-project --project-id <server-project-id> --device-id <paired-device-id>
```

If server registration succeeded but local persistence failed, recover the local mapping after confirming the server project ID:

```sh
ed-unreal-companion link-project --project-id <server-project-id> --device-id <paired-device-id> --tenant-id <tenant-id> --project-file "/path/to/MyGame.uproject"
```

Remove only the local mapping:

```sh
ed-unreal-companion unlink-project --project-id <server-project-id> --device-id <paired-device-id>
```

Unlinking does not delete server metadata or revoke project grants.

## Read-only project discovery

A tenant owner/admin can grant or revoke the `project:discover` capability from the Engineering Director project inventory. When granted, the dashboard displays the discovery grant ID. Use it with the paired device ID and server project ID:

```sh
ed-unreal-companion discover-project \
  --server-url https://your-engineering-director-origin \
  --device-id <paired-device-id> \
  --project-id <server-project-id> \
  --grant-id <read-only-discovery-grant-id>
```

The companion signs the request with the paired device key held in the OS credential store. The server checks the device signature, replay nonce, tenant/device/project association, and active read-only grant. It returns only the registered project ID, display name, device ID, and registration time. If a matching local registry record exists, the companion revalidates its project root and descriptor before displaying the local path.

This is a signed HTTPS metadata-discovery operation, not a persistent live connection. It does not read or transfer project files, execute commands, create assets, control Unreal Editor, build the project, or package a game.

## Queued read-only discovery

A tenant owner/admin can grant `project:discover` for a registered project, then use **Queue discovery** in the Engineering Director project inventory. The queued command is bound to the selected tenant, device, project, and grant, and expires after two minutes.

On the paired device, start the companion poller:

```sh
ed-unreal-companion poll \
  --server-url https://your-engineering-director-origin \
  --device-id <paired-device-id>
```

The default poll interval is five seconds and can be set from 1 to 60 seconds with `--interval-seconds`. Transient failures use bounded backoff up to 60 seconds. Press Ctrl+C to stop. For a single poll cycle, use `run-pending-once` instead of `poll`.

The companion sends an Ed25519-signed, tenant-bound poll request over outbound HTTPS. The server claims at most one active command for the paired device. The companion accepts only `project:discover`, revalidates the locally registered project root and `.uproject` descriptor, and returns a signed result. The result contains only the project display name and validation status. It does not contain the local absolute path, source files, or descriptor contents.

The server consumes a fresh nonce and checks the device, tenant, project, exact discovery grant, command lease, and expiry before recording the result. Revoked grants, cancelled commands, expired leases, or mismatched command scope fail closed. Polling is periodic outbound HTTPS, not a persistent push connection.

## Recovery

The private key is written to the OS credential store before the network request. If the network outcome is unknown, the pending key is retained rather than silently discarded.

Check the Engineering Director device inventory. If the server registered the device, use the displayed IDs to promote the pending key:

```sh
ed-unreal-companion recover --session-id <session-id> --device-id <device-id>
```

An existing pending key is never overwritten by a new pairing attempt.

## Verification

```sh
cargo fmt --all -- --check
cargo test --all-targets
cargo clippy --all-targets -- -D warnings
cargo build --release
```

The repository CI workflow builds and tests the package on Ubuntu, Windows, and macOS. The latest Ubuntu and Windows formatting, test, Clippy, release-build, and artifact-upload jobs passed. macOS remains queued and is not yet verified.

## Current limitations

The companion now has an authenticated periodic HTTPS polling loop and a signed result path for one read-only operation: validating an explicitly registered local project root and .uproject descriptor. It does not enumerate arbitrary folders, read or transfer source files, execute shell commands, build games, control Unreal Editor, create Blueprints/assets, run play-tests, profile, or package games. Those capabilities require separate operation-specific grants, approval, execution, cancellation, rollback, and Unreal Editor integration. Physical-device and real-service end-to-end testing remain outstanding.


## CI binaries

The Ubuntu and Windows release binaries are uploaded as GitHub Actions artifacts for 14 days. Open the successful "Unreal companion" workflow run and download the artifact matching your operating system. These are unsigned development binaries, not installers or production releases. Verify the source commit and artifact workflow result before running them.
