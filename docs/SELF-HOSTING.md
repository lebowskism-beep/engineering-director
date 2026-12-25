# Self-hosting Engineering Director

Engineering Director's main web application can be built as a standard Node.js 24 container. This is a portability target, not a production deployment recipe or a claim that every external service has already been replaced.

## Build

From the repository root:

```sh
docker build -t engineering-director:local .
```

The image runs the repository's pinned pnpm version, installs from the frozen lockfile, builds the Eve/Nitro application, and builds Next.js. It listens on port 3000 and exposes the Eve health endpoint at `/eve/v1/health`.

## Required runtime services

For a durable multi-user deployment, provide:

- PostgreSQL 17 or a compatible supported PostgreSQL release.
- A persistent database role with only the required application and workflow privileges.
- A shared, managed workflow encryption key set. Keep old keys available during rotation until stored workflow payloads have been re-encrypted or expired.
- A private S3-compatible object store if workspace file storage is enabled.
- An explicitly selected model provider. No provider is selected by this container automatically.
- A separately isolated execution provider for untrusted code. Do not run arbitrary user code inside the application container.

The main application uses PostgreSQL for application data. To select the durable Postgres workflow world, configure `WORKFLOW_TARGET_WORLD=@workflow/world-postgres`, `WORKFLOW_POSTGRES_URL`, `WORKFLOW_POSTGRES_JOB_PREFIX`, `WORKFLOW_POSTGRES_WORKER_CONCURRENCY`, `WORKFLOW_POSTGRES_MAX_POOL_SIZE`, and `WORKFLOW_POSTGRES_ENCRYPTION_KEYS` according to `.env.example`. Use a direct connection or a session-mode pooler. Transaction pooling is not supported for the workflow world because it relies on LISTEN/NOTIFY.

## Run

Supply secrets through your container platform's secret manager or a protected environment file outside the image. Never bake credentials into build arguments or the image.

```sh
docker run --rm -p 3000:3000 \
  --env-file /secure/path/engineering-director.env \
  engineering-director:local
```

The container does not set `VERCEL=1`. Vercel-specific sandbox execution therefore cannot be selected accidentally. Leave disposable execution disabled until an independently operated provider has passed the isolation suite. The existing local interpreter is not a substitute for a microVM when running untrusted arbitrary code.

## Authentication status

The current application authentication adapter still verifies Neon Managed Better Auth tokens. Building and running the application container does not remove that service dependency. The self-hosted Better Auth provider is a separate migration and must pass the authentication conformance suite before any Preview or Production sign-in cutover.

## OAuth pages

The native OAuth sign-in/consent application currently lives under `apps/oauth-pages` and is built separately with `pnpm build:oauth-pages`. This image does not bundle or host that separate application. Moving those routes into the main application or publishing a second portable image is a follow-up task; the Render bridge must not be removed until callback, cookie, trusted-origin, and native PKCE flows are verified on the replacement.

## Operational requirements

- Terminate TLS at a trusted reverse proxy or load balancer.
- Restrict ingress to the intended application origin.
- Keep database, workflow, model, storage, and OAuth credentials server-side.
- Configure backups, restore tests, metrics, logs, rate limits, and alerting outside the application image.
- Set explicit provider-side spend and concurrency limits for any metered inference or execution service.
- Run the complete CI suite and the authentication, storage, and execution conformance tests before exposing the service to users.

This container establishes a generic Node deployment path. It does not itself provide HA, horizontal worker coordination, database backups, secrets management, or a replacement for managed authentication and hosted execution.
