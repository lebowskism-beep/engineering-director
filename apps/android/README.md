# Engineering Director Android client

This is the first native Android client, built with Expo + React Native. It is not a WebView wrapper.

## Distribution target

Engineering Director targets private, controlled Android distribution, not public app-market publication. Google Play submission and a public store listing are not release requirements. See [Private Android distribution](../../docs/PRIVATE-ANDROID-DISTRIBUTION.md) for signing, verified callback, device acceptance, artifact provenance, and recipient/update requirements.

## Current scope

- Hosted Neon Preview Authorization Code + PKCE sign-in.
- Callback state, issuer, and app URI validation.
- Rotating access/refresh token storage through expo-secure-store.
- Organization and workspace listing through the existing authenticated APIs.
- An authenticated Eve health check using the shared mobile streaming transport.
- Expo SDK 58, React Native 0.88, React 19.3.

## Configuration

Copy .env.example to .env and set the Preview-only public client values. These are public OAuth client settings, not secrets. Do not add a client secret, production resource identifier, production API URL, or signing key to the app bundle.

The Preview OAuth callback bridge currently returns to `engineeringdirector://oauth/callback`. This custom scheme is for development and controlled Preview testing only. Before a privately distributed release, replace it with a verified Android App Link backed by a domain association file and the actual release signing certificate fingerprint. Do not ship the custom-scheme callback as a production authentication destination.

The checked-in example points `EXPO_PUBLIC_API_BASE_URL` at the isolated Preview backend for the current release branch. This enables authenticated organization/workspace loading and agent health checks; API routes still enforce Neon bearer authentication and tenant/workspace authorization. Override the value for local or self-hosted development. Never embed the Production host in a debug build.

## Local development

~~~sh
npm ci
npm run doctor
npm run start
~~~

Use a development build or a generated APK for testing OAuth callbacks. Expo Go does not provide the custom app scheme needed for this flow.

## Live voice prototype

The workspace includes an opt-in GPT-Live 1.2 WebRTC voice path. It delegates spoken work to the same Eve session used by typed messages; it is not a separate task agent.

To test it in a controlled Preview environment:

- Configure `ENGINEERING_DIRECTOR_VOICE_ENABLED=true` and `OPENAI_API_KEY` on the self-hosted backend only.
- Build and install the native Android development APK. Expo Go does not include the required native WebRTC module.
- Select a tenant/workspace, sign in, and explicitly start voice. Android requests microphone permission at runtime.
- Keep the workspace visible for approvals and questions. Spoken agreement does not approve consequential actions.
- Ending voice stops microphone capture but does not cancel an Eve task that has already been accepted.

The server verifies sign-in and active tenant membership before creating a provider session. The API key never belongs in the Android app configuration. Live provider usage can incur charges. Voice remains disabled unless the server feature flag is explicitly enabled. The Android client offers the documented built-in voice catalogue, stores the selected voice in secure local storage, and displays recent user/assistant transcript captions; the voice selection applies to the next session.

This is a prototype, not a release-ready voice feature. Physical-device audio routing, TURN/network reliability, interruption and reconnect behavior, usage limits, session expiry, and the selectable voice catalogue still require validation and implementation.

## Build status

The repository's Android CI builds a debug APK artifact configured for the isolated Preview API. A debug APK is for controlled testing only. A privately distributed release requires a protected signing key, a verified Android App Link, a configured private-distribution OAuth client/resource, a running backend, and physical-device acceptance. No release signing credentials or production resources are configured here.
