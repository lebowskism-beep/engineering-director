# Engineering Director platform smoke app

A small, read-only Node.js diagnostic client for the Engineering Director Preview API.

It does not create tenants or workspaces, change preferences, start agent runs, upload screenshots, invoke a model, or write to the database. It checks authentication rejection, authenticated tenant/workspace reads, model-preference reads, and local-model availability. The local-model status endpoint may perform a runtime availability probe if local routing is enabled; it does not generate model output.

## Run

Requires Node.js 20+.

```bash
ED_BASE_URL=https://your-preview-host.example \
node experiments/platform-smoke/smoke.mjs
```

Without a token, the script checks that protected tenant and model-preference endpoints reject unauthenticated requests, then reports authenticated checks as blocked. To run the full read-only API suite, also provide a short-lived token:

```bash
ED_BASE_URL=https://your-preview-host.example \
ED_ACCESS_TOKEN='your short-lived access token' \
node experiments/platform-smoke/smoke.mjs
```

Optionally set `ED_TENANT_ID` and `ED_WORKSPACE_ID` to select a specific active scope. If omitted, the script selects the first tenant and first workspace returned to the authenticated account.

Pass credentials through your shell environment. Do not commit them, paste them into chat, or run the command in a shared terminal. The script never prints the access token or response bodies that could contain personal data.

## Scope and limitations

This is an API smoke test, not a full acceptance test. It cannot prove Android UI behavior, OAuth browser handoff, streaming chat, screenshot vision inference, live voice, GitHub private-repository access, or production readiness. It intentionally does not call model-generation endpoints or mutate account data.

A result of `BLOCKED` means the test could not reach a required dependency or lacked valid credentials. A local model reported unavailable is shown as a warning, not misreported as a successful inference test.
