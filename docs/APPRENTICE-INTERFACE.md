# Apprentice interface refresh

## Design direction

A calm, modern AI workspace using warm ivory, quiet sage, and soft moss accents. The visual language is original to Apprentice and does not reuse competitor logos, illustrations, or proprietary assets.

## Product patterns applied

The interface adopts familiar, low-friction patterns from leading AI products:

- A persistent, compact navigation rail for chat, projects, and activity.
- A prominent new-chat action and a central conversation surface.
- A generous, focused message composer with clear attachment affordances.
- A quiet model and account control area.
- A first-run welcome state with example prompts and a distinctive product mark.
- Clear work status, approval prompts, and durable activity history.
- Responsive navigation and a composer that remains usable on narrow screens.

The design borrows interaction conventions, not competitor identity or exact visual assets. ChatGPT Projects and Claude Artifacts illustrate the value of keeping conversations, project context, and reusable work close together. Apprentice preserves its existing repository/workspace and durable orchestration machinery rather than pretending those capabilities are present when they are not.

## Preserved behavior

- Neon authentication and OAuth consent.
- Organization and repository workspace selection.
- Existing model preference and local-model availability checks.
- Eve-powered chat session persistence and resume.
- Screenshot attachment and vision analysis flow.
- Approval and input interactions.
- Durable orchestration monitor and paginated activity history.
- Existing server-side authorization and approval boundaries.

## Browser verification

The isolated `apprentice-ui-e2e.yml` workflow builds the production app and launches it on an ephemeral GitHub-hosted runner. Playwright drives desktop and mobile journeys with mocked authentication, project, and agent API boundaries. It checks brand/navigation, chat and composer visibility, new-chat focus behavior, navigation anchors, responsive overflow, and the auth sign-up state. Screenshots are retained as CI artifacts for visual inspection.

The E2E harness deliberately stubs auth, project, model-status, and Eve transport. It does not prove live identity-provider, database, model-provider, or agent-stream integration. Those remain covered by their existing integration suites and need live acceptance separately.

## Run locally

Install the locked dependencies with `pnpm install --frozen-lockfile`, then install Playwright locally without changing the lockfile using `npm install --no-save --package-lock=false playwright`. Install Chromium with `npx playwright install chromium`. Build and start the app with `pnpm build` and `pnpm start --hostname 127.0.0.1 --port 3000`. In another terminal, run `mkdir -p artifacts && BASE_URL=http://127.0.0.1:3000 node scripts/e2e-apprentice.mjs`.


## Release gate

This branch is a draft proposal only. Merge and deployment remain separate, explicit approvals. Visual parity is judged through the included screenshots and responsive browser checks, not by copying another provider's branding or claiming feature parity.
