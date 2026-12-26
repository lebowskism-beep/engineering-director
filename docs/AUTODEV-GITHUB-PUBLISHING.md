# AutoDev GitHub publishing

AutoDev can publish registered files in an authenticated repository workspace to a new branch and open a draft pull request. Publishing remains disabled until a GitHub App is configured.

## GitHub App setup

Create a GitHub App for AutoDev and install it only on repositories that should be writable.

Required repository permissions:

- Metadata: Read-only.
- Contents: Read and write.
- Pull requests: Read and write.

Do not grant Administration, Actions write, Checks write, Issues write, or organization permissions. No webhook is required for the initial publishing flow.

Generate a private key for the App. Keep the downloaded key outside the repository and never paste it into chat or source files.

## Hosted Preview configuration

Set these as server-only Vercel Preview environment variables for the AutoDev project:

- GITHUB_APP_ID: the numeric GitHub App ID.
- GITHUB_APP_PRIVATE_KEY: the complete PEM private key, stored as a sensitive/encrypted variable.

Do not add either value to NEXT_PUBLIC variables, source files, or the session sandbox. Do not configure them in Production until a separate production release review.

The app discovers the installation for the selected repository and requests a short-lived installation token scoped to that one repository with only contents:write and pull_requests:write.

## Publishing behavior

The publish_workspace_changes tool:

1. Requires explicit approval showing the source commit, workspace revisions, branch, commit message, PR title, and files.
2. Revalidates the authenticated tenant/workspace membership and both workspace revisions.
3. Captures a stable snapshot while holding the durable workspace snapshot lock.
4. Requires all baseline-backed files to share one immutable source commit.
5. Rejects sensitive paths, invalid paths, binary content, high-confidence credential patterns, and snapshots larger than 10 MB.
6. Requires the source commit to be an ancestor of the repository default branch.
7. Creates a new autodev/* branch and opens a draft pull request.

AutoDev never pushes to the default branch, merges the pull request, or invokes Vercel deployment APIs. GitHub pull-request checks run according to the repository's existing workflow configuration. A GitHub-to-Vercel integration may independently create a Preview deployment for the new pull request.

## Cost boundary

The publishing operation itself does not use a paid model, sandbox, or infrastructure provider. This repository is public, so standard GitHub-hosted Actions runners are eligible for the public-repository free usage policy. AutoDev must still avoid enabling paid model inference or metered Vercel Sandbox execution under the current $0 spending limit.

## Recovery and failure behavior

The branch name is supplied in the approved tool input so a retry can reuse the same branch. If GitHub creates the branch but fails to open the draft PR, the tool reports that state and instructs the operator to retry with the same branch name. It never force-updates an existing branch. If the source commit is no longer an ancestor of the default branch, the workspace must be refreshed before publishing.
