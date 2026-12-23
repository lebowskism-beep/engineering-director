# Engineering Director Android client

This is the first native Android client, built with Expo + React Native. It is not a WebView wrapper.

## Current scope

- Hosted Neon Preview Authorization Code + PKCE sign-in.
- Callback state, issuer, and app URI validation.
- Rotating access/refresh token storage through expo-secure-store.
- Organization and workspace listing through the existing authenticated APIs.
- An authenticated Eve health check using the shared mobile streaming transport.
- Expo SDK 58, React Native 0.88, React 19.3.

## Configuration

Copy .env.example to .env and set the Preview-only public client values. These are public OAuth client settings, not secrets. Do not add a client secret, production resource identifier, production API URL, or signing key to the app bundle.

The Preview OAuth callback bridge currently returns to engineeringdirector://oauth/callback. This custom scheme is for development and controlled Preview testing only. Before a public release, replace it with a verified Android App Link backed by a domain association file and the actual release signing certificate fingerprint. Do not ship the custom-scheme callback as a production authentication destination.

The app can complete sign-in without an API host, but organization/workspace loading and agent health checks require EXPO_PUBLIC_API_BASE_URL to point to a running self-hosted Engineering Director backend.

## Local development

~~~sh
npm ci
npm run doctor
npm run start
~~~

Use a development build or a generated APK for testing OAuth callbacks. Expo Go does not provide the custom app scheme needed for this flow.

## Build status

The repository's Android CI builds a debug APK artifact. A debug APK is for controlled testing only. A release APK requires a protected signing key, a verified Android App Link, a production OAuth client/resource, and a production backend. None of those release credentials or production resources are configured here.