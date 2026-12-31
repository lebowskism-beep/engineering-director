# Nova-initiated Axiom tasks

This feature adds a bounded request/response path between the Engineering Director operator API and one paired Axiom runtime.

## Required deployment order

This branch is stacked on PR #56, which is stacked on PR #55. Merge and deploy the stack in order. Apply the Axiom database migrations through `0045_axiom_nova_task_roundtrip.sql` only after the existing Axiom mailbox roles and prerequisites have been provisioned. Do not apply this migration to a shared or production database before reviewing the migration and its role grants.

The runtime API requires the dedicated `DATABASE_AXIOM_URL` login. The existing Nova mailbox service continues to use its separate `DATABASE_NOVA_MAILBOX_URL` login. The local runtime never receives either database credential.

## Pair and grant the runtime

1. Register this host in the Axiom Runtime Manager using its Ed25519 public key and key ID.
2. Complete the pairing challenge with the matching private key.
3. Create a workspace grant containing `message.receive`. Add `message.send` only if the runtime also needs to send self-assessment messages to Nova.
4. Record the runtime ID and grant ID returned by the operator UI.

The private key must remain on the local host with mode `0600` or stricter.

## Configure the local worker

Add these host-only values to `.env.local`:

```dotenv
AXIOM_API_BASE_URL=https://your-engineering-director-deployment.example
AXIOM_RUNTIME_ID=
AXIOM_RUNTIME_KEY_ID=
AXIOM_RUNTIME_GRANT_ID=
AXIOM_RUNTIME_PRIVATE_KEY_PATH=/home/your-user/.config/axiom/runtime.key
AXIOM_RUNTIME_VERSION=0.1.0
ED_LOCAL_MODEL_BASE_URL=http://127.0.0.1:11434/v1
ED_LOCAL_MODEL_ID=qwen35-9b-8k:latest
```

`AXIOM_API_BASE_URL` must be the HTTPS origin of the deployed app, or an HTTP loopback origin for local development. The Ollama URL is restricted to loopback. No model-provider API key is used.

Compile the worker:

```bash
pnpm axiom:runtime:build
```

Start polling and processing:

```bash
pnpm axiom:runtime
```

The worker polls with a bounded lease, sends only the task prompt to the configured local Ollama model, and submits a signed result. It does not expose shell, filesystem, browser, or arbitrary tool access to the model.

## Submit and retrieve a task

An authenticated workspace owner/admin can submit a task:

```http
POST /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/tasks
Content-Type: application/json

{
  "grantId": "approved-workspace-grant-uuid",
  "prompt": "Summarize the runtime state provided in this task.",
  "idempotencyKey": "stable-uuid-for-retries",
  "ttlSeconds": 900
}
```

Poll the result:

```http
GET /api/workspaces/{workspaceId}/axiom-runtimes/{runtimeId}/tasks?taskId={taskId}
```

The GET endpoint returns `202` while queued or running, `200` after success/failure, and `410` if the task expired. Reuse the same idempotency key when retrying a submission.

## Connection boundary

This implements the authenticated application-to-runtime transport. A ChatGPT conversation cannot call an arbitrary custom HTTP endpoint merely because the endpoint exists. Direct invocation from ChatGPT still requires a supported, authenticated ChatGPT app/MCP connection to this API. Until that connector is configured and tested, the worker can communicate with the deployed Axiom service, but this ChatGPT session is not itself live-connected to it.