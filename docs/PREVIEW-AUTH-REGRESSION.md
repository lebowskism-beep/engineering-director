# Preview Neon Auth regression: branch mapping and trusted origins

## Incident summary (2026-12-25)

The sign-in and account-creation UI returned the generic temporary-unavailable message. The best-supported cause for the recorded failure is a trusted-origin mismatch: the deployment hostname was absent from the allowlist of the Auth branch actually configured in Vercel. Preview authentication depends on two independent pieces of configuration that were being treated as if they followed deployments automatically:

1. Vercel Preview environment variables are scoped to the Git branch. They do not dynamically resolve a Neon branch created for each Git branch.
2. Neon Auth trusted origins are an explicit allowlist. Unique Vercel deployment hostnames change between deployments; adding one generated hostname does not authorize the next one.

The canonical database checkpoint in docs/PROJECT-CONTEXT.md explicitly records that the automatically created Neon branch preview/feat/preview-tenant-db-boundary (br-nameless-silence-bojuc9f8) had the Neon Auth schema but no application schema or migrations. The application intentionally uses Neon branch preview/feat/android-native-client-final (br-soft-lab-bo3vkdfp), which contains migrations 0001-0014 and the restricted runtime/worker roles. Switching only the Auth endpoint to the empty branch would split Auth and application data and is not a valid repair.

## Verified current mapping

| Layer | Value |
|---|---|
| Vercel Git branch | feat/preview-tenant-db-boundary |
| Neon application/Auth branch | preview/feat/android-native-client-final |
| Neon branch ID | br-soft-lab-bo3vkdfp |
| Neon Auth endpoint | https://ep-dark-night-bopev3ad.neonauth.c-11.us-east-2.aws.neon.tech/neondb/auth |
| Stable Vercel branch origin | https://engineering-director-git-feat-preview-tenan-2c9cd3-kung-fu-drew.vercel.app |

The stable branch origin is already present in the trusted-origin list on br-soft-lab-bo3vkdfp. Use this stable branch URL for browser acceptance. Do not use a unique per-deployment URL as the canonical acceptance URL.

## Evidence and history

- Neon branch metadata shows br-nameless-silence-bojuc9f8 was created at 2026-12-25 07:43:48 UTC as preview/feat/preview-tenant-db-boundary; the established app branch br-soft-lab-bo3vkdfp was created at 2026-12-24 02:25:42 UTC.
- Vercel branch-scoped Auth variables were created at 2026-12-25 07:49:10 UTC for feat/preview-tenant-db-boundary. Their original comments say they were copied from the existing Preview environment for the same Auth endpoint. This is consistent with the documented intentional reuse of the app/Auth branch, not proof of an erroneous initial mapping.
- The failed deployment hostname was engineering-director-crhmue6a9-kung-fu-drew.vercel.app (deployment dpl_DjLoSJj8QZTjjHZwZKoNKMiEQAuk, commit f3a19ceb0d688b825a90c674b99a2ea0f3b09160). The established Auth branch's trusted-origin list did not contain that hostname. It did contain the stable branch alias and many older generated deployment hostnames. The exact failed origin was therefore absent from the actual Auth branch allowlist.
- The earlier diagnosis that the Auth endpoint must follow the Vercel Git branch was incorrect. The branch mapping is intentionally cross-branch because the new Neon branch was not provisioned with the application schema. The three Vercel Auth variables were restored to the documented app/Auth branch.

No historical incident ledger or prior fix commits specifically documenting earlier sign-in failures was found in the repository history inspected for this note. The recurrence mechanism above is directly evidenced by the current branch/deployment/allowlist records; it should not be represented as proof of the exact cause of every earlier incident.

## Durable guard

scripts/check-preview-auth-config.mjs runs before every Next.js build. On Vercel Preview it:

- Requires an explicit mapping for the deployed Git branch.
- Compares all three Auth environment variables against the approved Neon app/Auth branch mapping.
- Requires Vercel's stable branch URL to match the known trusted origin; it rejects unique deployment hostnames.
- Fetches the configured JWKS and verifies that signing keys are returned.
- Probes the Neon Auth session endpoint with the stable origin and checks credentialed CORS headers. A missing trusted origin fails the build.

Unknown Preview branches fail closed until their Neon application/Auth branch is provisioned and deliberately added to config/preview-auth-branches.json. The mapping is intentionally committed and reviewable; changing it requires updating the database branch mapping and this file together.

Unit tests cover wrong endpoint, browser/server URL drift, wrong JWKS, missing branch mapping, and per-deployment origin drift.

## Operational rule

1. Use the stable Vercel branch alias for Preview acceptance, not the unique deployment URL.
2. Never switch Neon Auth endpoints solely because a Neon branch with the same Git branch name was auto-created.
3. Before changing the mapping, verify the candidate Neon branch has the required application schema/migrations, runtime and worker roles, and the expected Auth integration.
4. Add the stable branch origin to the chosen Neon Auth trusted-origin allowlist once. Do not add every deployment URL.
5. If a Preview build fails the guard, preserve the exact error and compare Vercel branch-scoped variables, the mapping file, Neon branch metadata, and trusted origins before editing anything.

## Scope and safety

This is Preview-only. No Production environment variables, database branches, or deployments are changed by this guard. No credentials or secrets are stored in the mapping file.
