# Engineering Director OAuth pages

This is an isolated Next.js application for Neon Managed Auth sign-in, OAuth consent, and the native-app authorization-code callback bridge. It runs as a normal Node.js Next.js server so the same-origin Neon Auth API route and secure HTTP-only cookies are available. It is hosted independently of the main product app.

## Build and run

From the repository root:

```sh
NEXT_PUBLIC_NEON_AUTH_URL="https://<preview-auth-host>/<database>/auth" pnpm build:oauth-pages
NEON_AUTH_BASE_URL="https://<preview-auth-host>/<database>/auth" \
NEON_AUTH_COOKIE_SECRET="<random-secret-of-at-least-32-characters>" \
PORT=3000 pnpm exec next start apps/oauth-pages --hostname 0.0.0.0
```

The server requires a private cookie-signing secret. Generate it in the hosting provider's secret manager; never commit it or expose it to the browser. Render's Preview Blueprint generates this value automatically.

## Routes

- `/auth/sign-in`: Neon Managed Auth sign-in/sign-up followed by OAuth continuation.
- `/auth/consent`: displays the requesting public client, scopes, resource, and redirect destinations before the user accepts or denies.
- `/oauth/callback`: forwards only the authorization code, state, and standard OAuth error fields to the native `engineeringdirector://oauth/callback` deep link. The PKCE verifier remains in the native app.
- `/api/auth/[...path]`: same-origin Neon Auth server handler using the Preview branch's Managed Auth endpoint.

## Preview-only configuration

The OAuth server must remain disabled until this app is live on a stable HTTPS origin, the origin is added to the Preview branch's trusted origins, and the API's OAuth access-token audience contract has been validated. Configure the OAuth server's login and consent pages and public resource only on the isolated Preview branch. Do not configure Production from this app.
