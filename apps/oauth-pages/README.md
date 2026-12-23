# Engineering Director OAuth pages

This is a small static-exported Next.js application used only for Neon Managed Auth OAuth sign-in, consent, and the native-app authorization-code callback bridge. It is separate from the main product app so it can be hosted independently of Vercel.

## Build

From the repository root:

```sh
NEXT_PUBLIC_NEON_AUTH_URL="https://<preview-auth-host>/<database>/auth" pnpm build:oauth-pages
node scripts/test-oauth-pages-export.mjs
NEXT_PUBLIC_NEON_AUTH_URL="https://<preview-auth-host>/<database>/auth" PORT=3000 node apps/oauth-pages/server.mjs
```

The static output is written to `apps/oauth-pages/out`. The Node server adds a strict Content Security Policy, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, no-referrer, noindex, and no-store headers for HTML responses.

## Routes

- `/auth/sign-in/`: Neon Managed Auth sign-in/sign-up followed by `oauth2.continue()`.
- `/auth/consent/`: displays the requesting public client, scopes, resource, and redirect destinations before the user accepts or denies.
- `/oauth/callback/`: forwards only the authorization code, state, and standard OAuth error fields to the native `engineeringdirector://oauth/callback` deep link. The PKCE verifier remains in the native app.

## Preview-only configuration

The Neon OAuth server must remain disabled until this app is hosted on a stable HTTPS origin and that origin is added to the Preview branch's trusted origins. Configure the OAuth server's `login_page`, `consent_page`, and public resource only on the isolated Preview branch. Do not configure Production from this app.
