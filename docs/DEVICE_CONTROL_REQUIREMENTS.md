# Device control requirements

Status: Product requirement accepted; implementation not yet started.

## Product outcome

Engineering Director must be able to act as a voice-controlled personal assistant on the user's device. The user describes the desired outcome in natural language; the agent identifies available device capabilities, selects a safe execution path, performs the action where the operating system permits it, and reports verified results. It must not be a voice interface that can only provide instructions.

Android is the first-class mobile target. The architecture should permit future desktop and other platform adapters, while accurately reflecting each platform's distinct security model and capabilities.

## Capability model

The Android app exposes a typed, versioned, least-privilege capability bridge. The bridge reports runtime facts rather than relying on model assumptions:

- Device and OS version, app foreground/background state, and lock state where available.
- Installed/launchable app targets and supported Android intents/app links.
- Granted and denied runtime permissions, special app access, and user-revoked capabilities.
- Supported system settings panels and documented APIs for media, alarms, reminders, sharing, and other integrations.
- Whether a requested action can be completed directly, requires a system confirmation, requires a permission, or must be handed to the user.

The agent receives a capability manifest for the current device/session. It may plan multi-step workflows using only capabilities advertised by the bridge. Every invocation is validated again by native code at execution time because permissions and device state can change between planning and action.

## Initial Android capability tiers

### Tier 1: standard app and system integrations

Prioritize supported actions through official Android APIs, intents, app links, and system panels:

- Launch an installed app and open supported destinations.
- Open Wi-Fi, Bluetooth, location, display, sound, battery, app-permission, and other system settings panels where Android provides a supported settings action. Do not promise silent toggling of protected system switches.
- Control media playback for supported media sessions and expose current playback metadata only when authorized.
- Create alarms, timers, and reminders through supported APIs/intents or a platform-owned reminder store with clear user consent.
- Open navigation/search/share surfaces with user-visible handoff and confirmation where needed.
- Read and act on notifications only through a separately disclosed, user-enabled NotificationListenerService, with narrow processing and privacy controls.

### Tier 2: explicit permission integrations

Add only when the user enables the relevant capability and the implementation has a clear privacy/security case:

- Contacts, calendar, location, camera, microphone, files, and notification access.
- Messaging and calling integrations. Preview recipient/content and require confirmation before sending or placing a call unless a narrowly scoped, user-configured trusted automation explicitly authorizes it.
- AccessibilityService for cross-app UI automation only when no safer supported API exists. Explain the broad access it grants, require the user to enable it in Android Settings, provide a prominent disable path, and do not make it mandatory for core product operation.

### Tier 3: platform-restricted or unsupported actions

The agent must explain the limitation and provide a safe handoff instead of claiming success. Examples include protected system toggles, actions blocked while locked or in the background, app-private data, restricted settings, OEM-specific behavior, and operations that require user authentication or direct interaction.

## Security and consent

- Voice recognition is not authentication. Device actions execute only in an authenticated app/device session with the relevant capability and permission.
- Background audio, another person's speech, media playback, and uncertain transcription must never authorize consequential actions.
- Require a point-of-action confirmation for sending messages, calls, payments/purchases, deleting or modifying important data, sharing sensitive information/location, changing security settings, granting special access, or other high-impact operations.
- Use Android permission prompts and special-access settings as designed. Never attempt to bypass the OS or automate the permission-grant flow.
- Do not request broad permissions at install or first launch. Request a permission just in time, explain why it is needed, and keep the rest of the assistant functional when it is denied.
- Keep secrets and sensitive device content out of model prompts unless the user request and granted capability require the minimum relevant data. Minimize retention and provide user-visible controls for history and connected capabilities.
- Enforce an allowlisted action schema, parameter validation, caller/session binding, replay protection, rate limits for sensitive operations, and auditable outcomes in trusted native code.
- Provide immediate stop/cancel controls. Cancellation must reach the native operation where supported; if the OS has already completed an irreversible action, report that truthfully.

## Architecture

1. **Device capability contract:** shared typed schemas for capability discovery, action requests, permission requirements, action status, and result evidence. Version the contract.
2. **Android native bridge:** Kotlin/native modules or supported React Native modules implement platform APIs and intents. Do not put privileged OS operations in model-generated JavaScript or shell commands.
3. **Capability registry:** the server-side agent sees a scoped manifest for the current authenticated device and session. The client remains authoritative for device permission and runtime state.
4. **Policy and confirmation:** classify actions by impact; require explicit confirmation for high-impact actions and re-check immediately before execution.
5. **Execution and evidence:** return structured outcomes such as completed, opened, handed_off, permission_required, unsupported, blocked, cancelled, or failed. Where possible verify the resulting state rather than equating API invocation with success.
6. **Audit and privacy:** record action type, caller, confirmation, outcome, and minimal metadata. Avoid storing message bodies, contact details, location trails, or other sensitive payloads by default.
7. **Voice parity:** voice and text use the same authenticated session, capability manifest, action schemas, policy checks, and confirmation gates.

## Acceptance tests

- Launch a supported app and verify that it actually opens.
- Open supported system settings panels and verify correct destination; do not assert protected toggles changed unless the OS confirms it.
- Test each capability with permission granted, denied, revoked, and restricted by OS state.
- Test device locked, app backgrounded, process killed, network disconnected, and device rebooted conditions where applicable.
- Confirm ambiguous speech and background audio cannot trigger sensitive actions.
- Confirm cancellation, duplicate requests, retries, stale manifests, and permission changes cannot produce unsafe repeated actions.
- Confirm notification, accessibility, contacts, location, microphone, and camera access are separately disclosed, opt-in, and revocable.
- Confirm every result is truthful and the user can inspect what the agent attempted and what the OS actually did.

## Explicit limits

- Do not promise unrestricted control of Android or every third-party app. Android intentionally restricts protected settings, background execution, app-private data, and privileged operations.
- Do not use AccessibilityService as a hidden workaround for platform restrictions or as a prerequisite for ordinary assistant use.
- Do not treat opening a settings panel as changing the setting.
- Do not treat issuing an intent or API call as proof the requested outcome occurred.
- Do not execute high-impact actions solely on a voice transcript without a clear confirmation step.

## Delivery sequence

1. Define typed device capability and action contracts, including permission and impact metadata.
2. Implement Tier 1 Android actions through documented APIs and intents, with native verification and tests.
3. Integrate the capability manifest with the shared authenticated agent session and voice/text tool parity.
4. Add action previews, confirmations, cancellation, audit history, and accessible permission education.
5. Evaluate Tier 2 integrations one at a time with privacy review and explicit user opt-in.
6. Run device/OS compatibility, security, accessibility, and end-to-end voice action tests before public release.
