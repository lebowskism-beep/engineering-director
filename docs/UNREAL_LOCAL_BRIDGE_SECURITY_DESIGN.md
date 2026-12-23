# Unreal Local Bridge: Security and Integration Design

Status: implementation in progress. Server-side pairing, device revocation/inventory, a native Rust companion, a persistent local project registry, owner/admin project discovery grants, a durable command queue, signed HTTPS polling, and signed command-result submission are implemented on the feature branch. Linux and Windows companion CI pass; macOS CI and real-host end-to-end verification remain outstanding. There is no Unreal Editor automation.

## Implemented authorization foundation and remaining boundary

The repository contains server-side authorization/enrollment foundations, a native companion CLI, a local project registry, owner/admin device/project management, and a bounded command polling path. The companion initiates authenticated HTTPS requests; the service does not open an inbound connection to the user's machine.

- Protocol-v2 request validation with bounded payloads, short expiry windows, UUID-scoped device/project/grant identifiers, and strict command allowlisting.
- Ed25519 device request signing and signature verification.
- Durable database nonce claims to reject replay across process restarts and concurrent workers.
- Tenant-scoped checks for an active device, active tenant membership, active registered project, and the exact active `project:discover` grant.
- A same-origin-when-present, authenticated `POST /api/unreal/bridge/authorize` endpoint with bounded request-body parsing and non-cacheable responses.
- A signed `POST /api/unreal/bridge/commands/poll` endpoint that claims at most one queued command for the exact paired device and tenant. Claiming rechecks and locks the active project, grant, tenant, device, and membership scope in the database transaction.
- A signed `POST /api/unreal/bridge/commands/result` endpoint that accepts only a bounded metadata-only discovery report or a sanitized failure code. It rechecks the command ID, project, grant, active lease, device, tenant, and membership before recording completion.
- An authenticated owner/admin pairing-start endpoint that creates a five-minute, single-use session and returns the 256-bit secret once.
- A native-companion pairing-completion endpoint that accepts no user access token. It requires the one-time 256-bit secret and Ed25519 proof, locks the session row, revalidates the initiating user's active owner/admin membership, counts invalid attempts, and atomically consumes the session while registering the device.
- Authenticated owner/admin device inventory and revocation endpoints, plus a dashboard panel for device review and explicit revocation confirmation.

The legacy authorization endpoint still returns only an authorization result and request metadata. The separate command-poll endpoint lets the paired companion claim a narrowly typed command over outbound HTTPS. The companion performs only local registration revalidation for `project:discover`, then submits a signed metadata-only result. No server-supplied filesystem path or arbitrary process command is accepted. Pairing alone still does not establish a persistent connection.

### Initial Rust companion CLI

The feature branch now includes `apps/unreal-companion`, a Rust CLI for pairing and local project registration:

- Reads the one-time pairing JSON through a hidden terminal prompt rather than command-line arguments.
- Validates canonical session, secret, challenge, expiry, and server URL. HTTPS is required except for loopback development.
- Generates an Ed25519 key pair locally and creates the same domain-separated proof payload as the server.
- Uses a redirect-disabled HTTPS client and sends no browser access token.
- Stores the private key in the platform credential store through the Rust `keyring` crate (Windows Credential Manager, macOS Keychain, and Linux Secret Service). Native credential-store behavior still requires verification on real hosts.
- Stores a pending key before the network request and provides a recovery command if the server response or credential promotion is interrupted. Existing pending keys are never overwritten.
- Attempts to zeroize transient secret buffers and does not log pairing material.

The Rust package and three-platform CI workflow are present. The CLI supports `run-pending-once` and continuous `poll` modes. Polling uses signed protocol-v2 requests, default TLS validation, disabled redirects, bounded response bodies, one command at a time, a 1-to-60-second configured interval, bounded retry backoff, and Ctrl+C shutdown. The only dispatched operation is `project:discover`: the companion revalidates the registered local descriptor and returns a signed metadata-only report. It does not transmit local paths or descriptor contents and does not execute shell commands. Linux and Windows formatting, tests, Clippy, and release builds pass; macOS CI is still queued. The CLI is not yet packaged or installed on a real host.

### Replay-record retention

The durable nonce table intentionally retains consumed request nonces until their request expiry. A bounded cleanup primitive, `pruneExpiredUnrealBridgeNonces`, now deletes expired rows in batches of at most 5,000 using `FOR UPDATE SKIP LOCKED`, so concurrent maintenance workers do not contend on the same rows. The helper is not called from the authorization request path and is not yet wired to a scheduled maintenance runner. A trusted server-side maintenance task must invoke it periodically before this prototype is suitable for sustained production traffic. Do not expose nonce cleanup as a user-controlled API.

Not implemented:
- Packaged/released companion installers and physical-device installation verification.
- Persistent push/IPC transport, push notifications, and host-level reconnect supervision. The current transport is periodic HTTPS polling.
- Race-free OS sandboxing, explicit Windows registry ACL verification, and Windows native file-ID identity checks.
- Unreal Editor integration, build/test execution, Blueprint/asset authoring, profiling, or packaging.

Migrations `0010_unreal_bridge_security`, `0011_unreal_bridge_pairing_sessions`, `0012_unreal_bridge_device_display_name`, `0013_unreal_bridge_project_grant_uniqueness`, and `0014_unreal_bridge_command_queue`, plus their database tests, are part of the feature branch and CI. None has been applied to a production database. The server-side pairing flow is implemented, but must not be described as a complete bridge or as an operational local connection. The migration has not been applied to production.


## Scope

The next Unreal milestone is a local companion process that can safely expose narrowly scoped Unreal project operations to Engineering Director. The first release remains read-only: report capabilities, enumerate a user-approved project, inspect the project descriptor, and return a bounded inventory. Later releases may add explicit build/test and Editor operations behind separate capability grants.

The bridge is not a general-purpose remote shell, file server, or arbitrary process launcher.

## Security objectives

1. A client cannot access a project until a person explicitly approves that project root.
2. Every request is authenticated, authorized for one registered project, versioned, bounded, and auditable.
3. The host never accepts arbitrary paths, shell text, executable names, environment variables, or unrestricted arguments.
4. A compromised web page or unrelated local process cannot silently take control of the companion.
5. Network loss, malformed messages, expired credentials, unknown commands, and unavailable Unreal installations fail closed.
6. The user can revoke a client pairing or project grant without deleting project data.
7. The bridge reports the difference between detected, available, authorized, and verified capabilities.

## Threat model

Assume an attacker may control a browser tab, submit malformed requests, replay old messages, guess pairing codes, race filesystem changes, create symlinks/junctions, or attempt to use the bridge as a route to arbitrary command execution. Do not assume that loopback networking is private: web pages can attempt requests to local services, and local processes may bind or connect to loopback ports.

The companion process and the user's OS account are trusted computing-base components. A fully compromised OS account is outside the protection boundary. The bridge must not claim to defend against an administrator or malware already running with the user's privileges.

## Recommended connection model

Prefer a signed desktop companion with an outbound, authenticated TLS connection to the Engineering Director service. The companion initiates the connection; do not expose a LAN listener or unauthenticated localhost HTTP API. This avoids relying on browser-origin checks as the primary security boundary and avoids inbound firewall configuration.

The companion should:
- establish TLS with normal certificate validation;
- authenticate using a device identity created during explicit pairing;
- maintain a reconnectable outbound channel with bounded message sizes and heartbeat timeouts;
- accept only server-authorized request envelopes;
- bind each request to a paired user, workspace, device, registered project ID, and capability grant;
- reject requests whose expiry, nonce, protocol version, or authorization scope is invalid;
- never accept a raw shell command or arbitrary executable path.

A direct local IPC transport may be used when a native desktop client is present. Use OS named pipes on Windows and Unix domain sockets on macOS/Linux, with restrictive permissions and peer-identity checks where supported. Do not make a browser-accessible localhost HTTP server the security foundation.

## Pairing and device identity

The implemented server-side pairing ceremony currently works as follows:
1. An authenticated tenant owner/admin starts pairing from the Engineering Director service.
2. The service creates a cryptographically random 256-bit single-use secret and independent 256-bit challenge, with a five-minute expiry. Only the SHA-256 secret hash is persisted; the raw secret is returned once.
3. The companion generates an Ed25519 key pair and signs the domain-separated payload containing protocol label, version, session ID, and challenge.
4. The companion submits the session ID, one-time secret, public key, and proof signature to the completion endpoint. It does not need a user access token.
5. The server locks the pending session, revalidates the initiating user's active owner/admin membership, verifies the secret in constant time and the Ed25519 proof, and registers the device while consuming the session atomically.
6. Invalid attempts are counted and the session locks after five failures. Expired, consumed, locked, and invalid sessions fail closed.

Still required: a validated and packaged companion release, authenticated outbound live transport, device credential rotation/revocation within the companion, and physical-host verification of OS credential-store behavior. The dashboard now starts pairing and hands the one-time payload to the local CLI.

Use a public/private device key pair when the platform can store the private key securely. Otherwise, use a high-entropy random credential protected by the OS keychain and support rotation and revocation. Do not treat a user-entered short numeric PIN as a bearer credential.

## Project registration and authorization

A project is registered locally only after the user selects its root through a native file picker or an equivalent trusted OS UI. The companion stores:
- an opaque project ID;
- the canonical root path;
- filesystem identity metadata where available;
- registration timestamp and owning device identity;
- the set of explicitly granted capabilities.

Do not accept a root path supplied by the remote client as a registration action. The remote client may select only from projects already registered locally. A grant is scoped to one project and one device/workspace pairing. Revoking a grant immediately blocks subsequent requests.

The current `readLocalUnrealProject` utility remains defense in depth. It is not an OS sandbox and must not be represented as one. For stronger race resistance, use OS primitives that resolve paths relative to an already-open project-root handle where available, and re-check file identity at each boundary. Never follow symlinks or junctions outside the registered root. Avoid recursive traversal of generated directories and apply explicit depth, entry-count, byte, and time budgets.

## Request authorization envelope

Every future bridge request should include:
- protocol version;
- unique request ID;
- monotonic or server-validated expiry;
- one-time nonce;
- paired device identity;
- registered project ID;
- exact allowlisted operation;
- operation-specific typed arguments;
- authorization grant identifier.

The server-to-companion channel must authenticate the sender. The companion must independently validate the envelope and current grant rather than trusting that the cloud service performed all checks. Request IDs and nonces must be tracked for the lifetime of the credential window to reject replay. Unknown fields and unknown commands are rejected.

The existing `bridge-protocol.ts` parser validates a small local JSON request envelope only. It is not authentication, authorization, transport security, replay protection, or process isolation. Do not extend it by adding a generic `commandText`, `args`, `env`, or `executable` escape hatch.

## Capability model

Represent capabilities as explicit, independently granted operations rather than one broad "Unreal access" permission.

| Capability | Initial policy | Later policy |
|---|---|---|
| Report bridge capabilities | Allowed after pairing | Allowed |
| Discover registered project | Read-only grant | Allowed |
| Read bounded project metadata | Read-only grant | Allowed |
| Read selected source/config files | Not initially exposed | Per-project read grant with size and path limits |
| Write project source/config | Denied | Explicit per-task write grant, diff preview, backup and rollback |
| Invoke Unreal build/test | Denied | Allowlisted engine executable and argument schema, explicit approval |
| Launch or control Editor | Denied | Dedicated Editor integration and explicit approval |
| Create or modify Blueprint/assets | Denied | Unreal Editor API operations, transactional save and rollback |
| Arbitrary shell/process execution | Never supported by bridge protocol | Never supported |

Capability responses must distinguish:
- detected: the host found the relevant installation or project feature;
- available: the host can technically perform the operation;
- authorized: the user granted the operation;
- verified: a real test confirmed it works on this host/version.

## Process and Editor operations

When build/test support is introduced, resolve the Unreal installation from trusted local installation metadata and validate its expected directory structure. Do not accept executable paths from remote requests. Use fixed operation IDs and typed parameters, such as target name, build configuration, platform, and project ID. Validate every value against the local project and detected engine version.

Do not use a shell. Spawn only a known executable with a fixed argument vector, a sanitized environment, a controlled working directory, resource/time limits, and captured bounded output. Record the operation, parameters, start/end time, exit status, and log references. A build is a side effect and must have its own approval capability.

Blueprints and many Unreal assets are binary `.uasset` files. Do not attempt to edit them as ordinary text. Asset creation/modification must go through a version-compatible Unreal Editor integration, with an operation plan, preview where possible, transactional save, and recoverable backup.

## Audit and privacy

Audit security-relevant events: pairing, revocation, project registration, grant changes, accepted/rejected operations, build/editor invocations, timeouts, and failures. Logs must not contain pairing secrets, device credentials, access tokens, private keys, or full environment variables. Project paths and source excerpts may be sensitive; minimize collection and provide clear retention controls.

## Reliability and resource limits

- Enforce message-size limits before parsing.
- Enforce request deadlines and cancellation.
- Bound queue length, concurrent operations, CPU time, memory, and returned output.
- Make read operations idempotent.
- Give every mutating operation an idempotency key and transaction/rollback strategy.
- On disconnect, cancel only operations that are safe to cancel; report durable operation state for builds or Editor tasks that continue.
- Never silently switch from a local operation to a hosted shell or another execution provider.

## Implementation sequence

1. Define typed bridge envelopes, capability declarations, error codes, and replay-protection tests.
2. Build a companion process with device identity, pairing, revocation, secure credential storage, and outbound authenticated transport.
3. Add native project registration and project-scoped read-only discovery using the existing reader.
4. Add host/engine detection and version compatibility reporting.
5. Add an allowlisted Unreal C++ build/test operation with explicit approval, timeouts, and bounded logs.
6. Add Editor integration for Blueprint and asset operations, with transactional save and rollback.
7. Build and test a benchmark game from an empty project, recording which steps are automated and which require human validation.

## Verification gates

Do not call the bridge production-ready until tests demonstrate:
- pairing expiry, single use, rate limiting, rotation, and revocation;
- authentication failure and replay rejection;
- cross-user, cross-workspace, cross-device, and cross-project denial;
- path traversal, symlink/junction, and filesystem-race resistance;
- strict command allowlisting and rejection of arbitrary process inputs;
- bounded payloads, timeouts, cancellation, and output truncation;
- auditable operation outcomes without secret leakage;
- Windows, macOS, and Linux packaging and installation behavior.

The first milestone is complete only when a real companion process can be paired, registered to one local project, and perform read-only discovery through the authenticated channel. Unit tests for the parser and filesystem reader alone do not satisfy that gate.


## Pairing persistence implementation milestone

The feature branch now includes the durable storage foundation for explicit companion enrollment:

- Migration `0011_unreal_bridge_pairing_sessions` adds tenant- and user-bound pending pairing sessions.
- The database stores only a SHA-256 hash of the 256-bit one-time pairing secret, plus the independent 256-bit proof challenge. The raw secret is not persisted.
- Sessions expire within five minutes, have a bounded device label, and allow at most five failed attempts before entering a locked state.
- `src/db/unreal-bridge-pairing.ts` provides transaction-scoped creation, row-locked lookup of unexpired pending sessions, bounded failure accounting, and an atomic consume-and-device-insert operation.
- The completion operation inserts the device and consumes the session in one SQL statement. Callers must verify the secret and Ed25519 proof while holding the session row lock, and must execute completion inside the same database transaction. If device insertion fails, the transaction must roll back the session consumption.
- PostgreSQL regression coverage and TypeScript unit tests are included in CI.

This paragraph describes the original persistence-only migration milestone and is superseded by the implementation above: authenticated pairing, proof verification, device revocation, native companion OS credential storage, and signed HTTPS polling are now implemented. Physical-host credential-store verification, scheduled retention cleanup, and a packaged companion release remain outstanding. The migrations remain feature-branch code and have not been applied to production.


## Pairing API milestone

Two authenticated API endpoints now provide the server side of the one-time enrollment ceremony:

- `POST /api/unreal/bridge/pairing/start` requires an active tenant owner/admin, creates a five-minute pairing session, returns the high-entropy secret once, and persists only its SHA-256 hash and independent challenge. The response is private/no-store.
- `POST /api/unreal/bridge/pairing/complete` requires an active tenant owner/admin, locks the pending session, compares the secret in constant time, validates an Ed25519 SPKI public key, verifies the signed challenge, and counts invalid attempts. The fifth failed attempt locks the session.
- Successful completion consumes the session and inserts the device in the same database transaction. The raw pairing secret is never persisted. The session cannot be reused after completion.
- Both endpoints enforce bounded request bodies, strict payload validation, same-origin checks when an Origin header is present, and non-cacheable responses. Tests cover auth, membership/role checks, body limits, secret non-persistence, failed attempts, proof validation routing, and storage failures.

This is server-side API support only. A user-facing pairing approval screen, desktop companion client, OS credential storage, secure companion-to-service transport, device listing/revocation UI, and end-to-end live enrollment test remain outstanding. The API does not yet establish a connected companion transport or permit arbitrary process execution.


## Device revocation API milestone

- Added `POST /api/unreal/bridge/devices/revoke`, restricted to authenticated tenant owners/admins.
- Revocation updates the paired device, all of its registered projects, and every project capability grant in one database transaction.
- The operation is tenant-scoped, idempotent for missing/already-revoked devices, and uses bounded request parsing with private/no-store responses.
- Added unit tests for database cascading revocation and route authorization/failure handling.

A device revocation immediately removes its eligibility from the existing active-device authorization query. The local companion credential should also be deleted from the OS credential store by the companion UX; that local deletion workflow is not implemented yet. Revocation UI, device listing, and a real transport disconnect/reconnect test remain outstanding.


## Companion device inventory milestone

- Added migration `0012_unreal_bridge_device_display_name` to preserve the user-selected companion name on the registered device record, with a bounded 1-80 character constraint and a safe default for existing rows.
- Pairing completion now transfers the validated pairing-session device name into the paired device record as part of the same atomic consume-and-register statement.
- Added `GET /api/unreal/bridge/devices`, restricted to authenticated tenant owners/admins. It returns a bounded inventory of up to 100 active devices with display name, registration time, last-seen time, and active project count. It never returns public keys or private credentials.
- Device revocation remains available through `POST /api/unreal/bridge/devices/revoke`.
- Added TypeScript unit/route tests and PostgreSQL regression coverage for device display-name constraints and preservation through pairing. CI applies migration 0012 and runs its database regression test.

This earlier API milestone has since been extended with the device-management UI, native Rust companion, OS credential storage, and signed outbound HTTPS polling. Physical-device installation, live revocation behavior, and persistent push/IPC transport remain outstanding.


## Companion device management UI milestone

- Added a tenant owner/admin dashboard panel for viewing registered Unreal companion devices.
- The panel shows only the API's bounded metadata: device name, registration time, last-seen time, and active project count.
- Device revocation requires an explicit browser confirmation and then calls the tenant-scoped revocation endpoint. The UI removes the device only after the server confirms success.
- The panel clears stale device data when the selected tenant changes and does not request device inventory for non-admin roles.
- The UI states plainly that the live authenticated connection and Unreal Editor integration are not yet available.

The device-management UI is now paired with the native Rust companion, OS credential storage, one-time pairing workflow, and authenticated outbound HTTPS polling. It still does not provide Unreal Editor automation or persistent push/IPC transport.


## Dashboard pairing handoff milestone

The tenant owner/admin panel now starts a five-minute pairing session and exposes the one-time pairing payload in a read-only field. The user explicitly copies the compact JSON payload into the native companion's hidden terminal prompt. The UI does not persist the secret to local storage, and clears the visible payload when the active tenant changes or the user dismisses it. It also displays the device UUID in the inventory so a user can recover a pending local key if the pairing response was lost.

The local CLI uses the server's exact domain-separated proof format, stores the private key in the OS credential store, and supports pending-key recovery. Cross-platform build/test verification is still pending. Pairing registration does not establish a live connection.


## Pairing-session retention maintenance

Added `pruneExpiredUnrealBridgePairingSessions` as a trusted server-side maintenance helper. It deletes expired pending/locked sessions and consumed sessions older than seven days in bounded batches (default 1,000, maximum 5,000) using `FOR UPDATE SKIP LOCKED` for concurrent workers. PostgreSQL regression coverage verifies that expired and old consumed rows are removed while active sessions and recently consumed records are retained.

The helper is not exposed through an API and is not yet connected to a scheduled maintenance runner. Production retention therefore still requires a separately reviewed trusted server-side schedule. No production migration or cleanup has been run.


## Pairing-session issuance limits

- Pairing start serializes creation by tenant and initiating user with a transaction-scoped PostgreSQL advisory lock.
- At most five unexpired, still-pending pairing sessions may exist for one tenant user at a time.
- The count excludes expired and locked sessions; consumed sessions no longer occupy the pending quota.
- A sixth concurrent or subsequent request is rejected with HTTP 429 before a session is inserted or its one-time secret is returned.
- The limit is enforced inside the database transaction, not only in the browser or API process, so parallel requests cannot race past it.


## Device-authenticated local project registration

- The companion can register an opaque project record using an Ed25519-signed protocol-v2 `register-project` request.
- The signed request includes the tenant ID, device ID, bounded display name, request ID, short validity window, and one-time nonce. The tenant ID and display name are covered by the signature.
- The native endpoint does not require a browser bearer token. It resolves the paired device's public key and active tenant membership from the device record, verifies the signature, and atomically consumes the nonce.
- Project insertion rechecks that the paired device, tenant, and membership remain active in the same transaction.
- Only the project display name is sent to the server. Local filesystem paths, source files, shell commands, and arbitrary project contents are not accepted by this endpoint.
- The companion now persists the local project mapping after server registration. An owner/admin can separately grant or revoke `project:discover`; the companion polls for an approved command and reports a signed metadata-only result. This is not a persistent push connection.


## Native companion local project registry

The Rust companion now persists server project IDs and explicitly selected local project roots in a versioned per-user JSON registry. The registry uses an inter-process lock, bounded reads and project counts, atomic replacement, and restrictive Unix permissions. Windows currently relies on inherited LocalAppData profile ACLs; explicit ACL verification and native file-ID identity checks remain outstanding. The registry is local-only: canonical paths are not sent to the server.

The CLI supports linking a server-registered project, listing local registrations, inspecting/revalidating a registration, and unlinking a local mapping. Unlinking does not revoke server grants. The registration flow checks the paired device's stored tenant binding before linking. Project-root and descriptor validation rejects a symlink at the selected root/descriptor, but symlinked ancestor components are canonicalized and allowed; this is not a race-free OS sandbox.

## Owner-managed read-only discovery grant

The owner/admin project inventory now exposes a single initial capability control: `project:discover`. A tenant owner/admin can grant or revoke it for one registered project/device. The server:

- Revalidates active owner/admin membership inside the database transaction.
- Locks the active project, device, tenant, and membership rows before granting.
- Stores the grantor subject and returns an opaque grant ID.
- Uses a partial unique index to prevent duplicate active grants for the same project/device/capability; the migration reconciles any prior duplicate active rows before creating the index.
- Allows revocation only for the exact active discovery grant in the selected tenant.
- Returns the active discovery grant ID in the bounded project inventory so the UI can reflect and revoke it.

This grant authorizes only the typed `project:discover` command. The companion revalidates the locally registered descriptor and returns bounded metadata; it does not expose a general file-read API, write files, build, launch processes, or control the Editor. Write, build, and Editor grants remain unavailable until their operation-specific approval, execution, cancellation, and rollback boundaries are implemented.


## Bounded command polling and result reporting

The first command loop is implemented for the single read-only `project:discover` capability:

1. An owner/admin grants discovery for a specific tenant, registered project, and paired device.
2. The dashboard queues a command with a two-minute expiry. The queue is capped at ten active commands per device. The record retains the requesting user subject and, on cancellation, the cancelling user subject.
3. The companion sends a tenant-bound, Ed25519-signed `poll-commands` request over outbound HTTPS. Polling defaults to five seconds, accepts a bounded interval, backs off on transient errors, and stops on Ctrl+C.
4. The server verifies the paired device, tenant, request signature, nonce, and active membership, then claims at most one command using a bounded lease and `SKIP LOCKED`. Attempts are capped.
5. The companion accepts only the typed `project:discover` operation. It resolves the project through its local registry and revalidates the registered root and `.uproject` descriptor. It does not accept a path from the server and does not invoke a shell or process.
6. The companion returns a signed result containing only the project display name and metadata-validation flags, or a bounded failure code. The local absolute path, descriptor contents, source files, and directory inventory are not sent.
7. The result endpoint rechecks device, tenant, exact project and grant, active grant status, command expiry, and the active lease before storing the result. A cancelled, expired, revoked, replayed, or mismatched command is rejected.

This is periodic outbound HTTPS polling, not a persistent push socket. The completed operation validates local registration metadata only. It does not yet inventory source/content files, automate Unreal Editor, create or modify assets, compile, run play-tests, profile, or package a game. Those require separate capability design and independent safety/approval boundaries.
