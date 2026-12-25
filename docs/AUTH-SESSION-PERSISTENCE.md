# Authentication Session Persistence

## Product behavior

Returning users should resume an authenticated session without re-entering their password while the provider session remains valid. Sign-out must explicitly clear the local session. Passwords are never copied into application storage.

## Platform implementations

| Platform | Session persistence | Startup restoration |
| --- | --- | --- |
| Web application | Neon Managed Auth browser/server cookies through `@neon/auth/next` | `authClient.useSession()` restores the current session before rendering the workspace |
| Hosted OAuth sign-in pages | Neon Managed Auth cookies scoped to the hosted sign-in origin | `getSession()` runs on page load; an existing session continues the pending OAuth authorization |
| Android | Rotating access/refresh token pair in Android-backed `expo-secure-store` | Native auth client loads the saved token pair and refreshes the access token before showing the signed-in workspace |

The browser and hosted OAuth pages may use different origins. Their cookies are not assumed to be shared. Each origin restores the session established on that origin; the OAuth authorization flow then returns to the requesting client.

## Security requirements

- Never persist raw passwords in local storage, AsyncStorage, preferences, files, or application databases.
- Web sessions must use the Neon Auth managed cookie/session mechanism. Do not mirror session tokens into `localStorage`.
- Native clients must use the operating system's protected credential storage and OAuth Authorization Code + PKCE.
- Persist refresh-token rotation atomically; preserve a valid stored refresh token after transient network failures.
- Clear local session material on explicit sign-out and when the provider definitively rejects a refresh token.
- Do not clear sessions solely because of temporary network, DNS, or service failures. Present a retry path.
- Do not treat a locally restored session as authorization for a tenant or workspace. Continue enforcing server-side identity and membership checks on every protected request.
- Future iOS, desktop, and other native clients must use their platform credential vault (for example, iOS Keychain or the operating system credential manager), PKCE, refresh-token rotation, and the same sign-out/error semantics. They must not reuse Android storage code or store passwords.

## Verification boundaries

The Android OAuth client has unit coverage for secure persistence, process/client recreation, token refresh, refresh-token rotation, transient failures, sign-out, and sign-out races.

The web clients use the Neon Auth SDK's cookie-backed session handling and session hooks. Their persistence is provided by the SDK and browser cookie policy, not by application-managed password storage. Browser restart behavior, cookie expiration, cross-origin OAuth continuation, and sign-out should be included in browser end-to-end acceptance tests. A blocked/cleared browser cookie or expired/revoked provider session requires sign-in again.
