import { createMcpHandler, McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { authenticateNeonUser } from "../../../src/auth/neon-managed-auth.js";
import { ExternalAgentGrantRequiredError } from "../../../src/auth/external-agent-grants.js";
import { hasActiveExternalAgentGrant } from "../../../src/db/external-agent-grants.js";
import {
  withAuthenticatedWorkspaceTransaction,
  WorkspaceAccessError,
} from "../../../src/db/workspace-transaction.js";
import type { DatabaseTransactionClient } from "../../../src/db/transaction.js";
import { listProjectArtifacts } from "../../../src/db/project-artifacts.js";
import { claimNovaChatAssignment, completeNovaChatAssignment, listPendingNovaChatAssignments } from "../../../src/db/nova-chat-assignments.js";
import { appendChatMessage } from "../../../src/db/chat-conversations.js";
import { NovaChatAssignmentSchema, validateNovaChatResult } from "../../../src/orchestration/nova-chat-contract.js";
import { createDurableOrchestrationStore } from "../../../src/orchestration/durable-orchestration-store.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../src/security/read-bounded-request-text.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";
const MAX_MCP_REQUEST_BYTES = 64_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface McpIdentity {
  userSubject: string;
  oauthClientId?: string;
  oauthScopes?: string[];
}

interface McpScope {
  userSubject: string;
  tenantId: string;
  workspaceId: string;
}

function privateError(message: string, status: number, headers?: HeadersInit): Response {
  const responseHeaders = new Headers(headers);
  responseHeaders.set("Cache-Control", "private, no-store");
  return Response.json({ error: message }, { status, headers: responseHeaders });
}

function unauthorized(request: Request, message: string): Response {
  const metadataUrl = new URL("/.well-known/oauth-protected-resource/api/mcp", request.url);
  return privateError(message, 401, {
    "WWW-Authenticate": `Bearer resource_metadata="${metadataUrl.href}"`,
  });
}

function isAllowedOrigin(request: Request): boolean {
  const host = request.headers.get("host");
  const requestUrl = new URL(request.url);
  if (host && host.toLowerCase() !== requestUrl.host.toLowerCase()) return false;

  const origin = request.headers.get("origin");
  if (!origin) return true;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false;
  }
  if (originUrl.origin === requestUrl.origin) return true;

  const configured = (process.env.APPRENTICE_MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return configured.includes(originUrl.origin) && originUrl.protocol === "https:";
}

async function requireCapability(
  client: DatabaseTransactionClient,
  identity: McpIdentity,
  tenantId: string,
  workspaceId: string,
  capability: "project.read" | "task.read" | "artifact.read" | "nova.chat",
): Promise<void> {
  if (!identity.oauthClientId) throw new ExternalAgentGrantRequiredError();
  const granted = await hasActiveExternalAgentGrant(client, {
    tenantId,
    workspaceId,
    actorSubject: identity.userSubject,
    oauthClientId: identity.oauthClientId,
    capability,
  });
  if (!granted) throw new ExternalAgentGrantRequiredError();
}

function toolFailure(error: unknown) {
  const message = error instanceof ExternalAgentGrantRequiredError
    ? "This connected application does not have the required user-approved workspace capability."
    : error instanceof WorkspaceAccessError
      ? "The selected workspace is unavailable."
      : "The requested Apprentice workspace data could not be read.";
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

function toolSuccess(value: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}

function createApprenticeMcpServer(identity: McpIdentity, scope: McpScope): McpServer {
  const server = new McpServer({ name: "apprentice", version: "1.0.0" });

  server.registerTool(
    "list_project_runs",
    {
      description: "List recent durable project runs in the authenticated Apprentice workspace. Returns bounded project summaries and task counts. Read-only.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(20).default(10),
      }),
    },
    async ({ limit }) => {
      try {
        const store = createDurableOrchestrationStore((work) =>
          withAuthenticatedWorkspaceTransaction(scope, async (client, access) => {
            await requireCapability(client, identity, access.tenantId, scope.workspaceId, "project.read");
            return work(client);
          }),
        );
        const projects = await store.listProjectRuns({
          tenantId: scope.tenantId,
          workspaceId: scope.workspaceId,
          userSubject: scope.userSubject,
          limit,
        });
        return toolSuccess({
          scope: "authenticated_workspace",
          count: projects.length,
          projects,
        });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "read_task_activity",
    {
      description: "Read a bounded page of task activity for one project run in the authenticated workspace. Requires task.read. Read-only.",
      inputSchema: z.object({
        orchestrationId: z.string().uuid(),
        after: z.string().regex(/^[1-9][0-9]{0,18}$/).optional(),
        limit: z.number().int().min(1).max(50).default(30),
      }),
    },
    async ({ orchestrationId, after, limit }) => {
      try {
        const result = await withAuthenticatedWorkspaceTransaction(scope, async (client, access) => {
          await requireCapability(client, identity, access.tenantId, scope.workspaceId, "task.read");
          const orchestration = await client.query(
            `SELECT id
             FROM app.agent_orchestrations
             WHERE tenant_id = $1::uuid
               AND workspace_id = $2::uuid
               AND id = $3::uuid
             LIMIT 1`,
            [access.tenantId, scope.workspaceId, orchestrationId],
          );
          if (orchestration.rowCount !== 1) return { notFound: true as const };
          const events = await client.query(
            `SELECT id::text AS id, task_id::text AS "taskId",
                    event_type AS "eventType", actor_kind AS "actorKind",
                    from_status AS "fromStatus", to_status AS "toStatus",
                    summary, details, occurred_at::text AS "occurredAt"
             FROM app.agent_task_activity_events
             WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
               AND orchestration_id = $3::uuid
               AND ($4::bigint IS NULL OR id > $4::bigint)
             ORDER BY id ASC
             LIMIT $5`,
            [access.tenantId, scope.workspaceId, orchestrationId, after ?? null, limit + 1],
          );
          const hasMore = events.rows.length > limit;
          const page = events.rows.slice(0, limit).map((row) => {
            const value = row as Record<string, unknown>;
            if (
              typeof value.id !== "string" ||
              typeof value.taskId !== "string" ||
              !["task.created", "task.status_changed"].includes(String(value.eventType)) ||
              !["system", "worker"].includes(String(value.actorKind)) ||
              typeof value.toStatus !== "string" ||
              typeof value.summary !== "string" ||
              typeof value.occurredAt !== "string" ||
              typeof value.details !== "object" || value.details === null || Array.isArray(value.details)
            ) throw new Error("Task activity record failed validation.");
            return {
              id: value.id,
              taskId: value.taskId,
              eventType: value.eventType,
              actor: { kind: value.actorKind },
              ...(typeof value.fromStatus === "string" ? { fromStatus: value.fromStatus } : {}),
              toStatus: value.toStatus,
              summary: value.summary,
              details: value.details,
              occurredAt: value.occurredAt,
            };
          });
          return {
            notFound: false as const,
            events: page,
            page: {
              limit,
              hasMore,
              nextCursor: hasMore && page.length > 0 ? page[page.length - 1]!.id : null,
            },
          };
        });
        if (result.notFound) return toolFailure(new Error("not found"));
        return toolSuccess(result);
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "list_project_artifacts",
    {
      description: "List finalized deliverable metadata for one project run in the authenticated workspace. Never returns object keys, storage credentials, signed URLs, or artifact bytes. Requires artifact.read. Read-only.",
      inputSchema: z.object({
        orchestrationId: z.string().uuid(),
        limit: z.number().int().min(1).max(50).default(20),
      }),
    },
    async ({ orchestrationId, limit }) => {
      try {
        const artifacts = await withAuthenticatedWorkspaceTransaction(scope, async (client, access) => {
          await requireCapability(client, identity, access.tenantId, scope.workspaceId, "artifact.read");
          return listProjectArtifacts(client, {
            tenantId: access.tenantId,
            workspaceId: scope.workspaceId,
            orchestrationId,
            limit,
          });
        });
        return toolSuccess({
          scope: "authenticated_workspace",
          orchestrationId,
          count: artifacts.length,
          artifacts: artifacts.map((artifact) => ({
            artifactId: artifact.artifactId,
            artifactName: artifact.artifactName,
            version: artifact.version,
            filename: artifact.filename,
            mediaType: artifact.mediaType,
            byteSize: artifact.byteSize,
            sha256: artifact.sha256,
            sourceCommit: artifact.sourceCommit,
            sourceSnapshotSha256: artifact.sourceSnapshotSha256,
            producingLane: artifact.producingLane,
            validation: artifact.validation,
            acceptanceStatus: artifact.acceptanceStatus,
            acceptanceNote: artifact.acceptanceNote,
            acceptedAt: artifact.acceptedAt,
            createdAt: artifact.createdAt,
          })),
        });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );



  server.registerTool(
    "list_pending_nova_chat_assignments",
    {
      description: "List unexpired Nova chat turns explicitly queued by this authenticated user in the current workspace for this approved OAuth client. Requires nova.chat. Returns bounded turn summaries; call claim_nova_chat_assignment to acquire a one-time lease before answering.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(10).default(5),
      }),
    },
    async ({ limit }) => {
      try {
        const assignments = await withAuthenticatedWorkspaceTransaction(scope, async (client, access) => {
          await requireCapability(client, identity, access.tenantId, scope.workspaceId, "nova.chat");
          return listPendingNovaChatAssignments(client, {
            tenantId: access.tenantId,
            workspaceId: scope.workspaceId,
            userSubject: scope.userSubject,
            oauthClientId: identity.oauthClientId!,
            limit,
          });
        });
        return toolSuccess({
          count: assignments.length,
          assignments: assignments.map((assignment) => ({
            assignmentId: assignment.assignmentId,
            conversationId: assignment.conversationId,
            turnId: assignment.turnId,
            status: assignment.status,
            expiresAt: assignment.expiresAt,
            userMessage: assignment.requestPayload.userMessage,
          })),
        });
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "claim_nova_chat_assignment",
    {
      description: "Claim one pending Nova chat assignment created by the authenticated user in this workspace. Requires the explicit nova.chat grant. Returns bounded project context, a one-time lease token, and expiry. No model is invoked and no paid inference is used.",
      inputSchema: z.object({
        assignmentId: z.string().uuid(),
      }),
    },
    async ({ assignmentId }) => {
      try {
        const claimed = await withAuthenticatedWorkspaceTransaction(scope, async (client, access) => {
          await requireCapability(client, identity, access.tenantId, scope.workspaceId, "nova.chat");
          return claimNovaChatAssignment(client, {
            tenantId: access.tenantId,
            workspaceId: scope.workspaceId,
            assignmentId,
            oauthClientId: identity.oauthClientId!,
          });
        });
        return toolSuccess(claimed);
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  server.registerTool(
    "submit_nova_chat_result",
    {
      description: "Submit the result for a claimed Nova chat assignment. Requires the same approved OAuth client, explicit nova.chat grant, and current one-time lease token. Validates assignment, turn, expiry, context references, response bounds, and free-only provider provenance, then appends the assistant response to the durable transcript atomically.",
      inputSchema: z.object({
        assignmentId: z.string().uuid(),
        claimToken: z.string().min(32).max(128),
        result: z.record(z.string(), z.unknown()),
      }),
    },
    async ({ assignmentId, claimToken, result }) => {
      try {
        const completed = await withAuthenticatedWorkspaceTransaction(scope, async (client, access) => {
          await requireCapability(client, identity, access.tenantId, scope.workspaceId, "nova.chat");
          const completion = await completeNovaChatAssignment(client, {
            tenantId: access.tenantId,
            workspaceId: scope.workspaceId,
            assignmentId,
            oauthClientId: identity.oauthClientId!,
            claimToken,
            resultPayload: result,
          });
          const assignment = NovaChatAssignmentSchema.parse(completion.assignment.requestPayload);
          const validated = validateNovaChatResult(assignment, result);
          if (completion.created) {
            await appendChatMessage(client, {
              tenantId: access.tenantId,
              workspaceId: scope.workspaceId,
              conversationId: assignment.conversationId,
              userSubject: scope.userSubject,
              turnId: assignment.turnId,
              role: "assistant",
              content: validated.assistantMessage || `Nova handoff ${validated.outcome.replaceAll("_", " ")}: ${validated.limitations.join(" ").slice(0, 22_000) || "No additional details were provided."}`,
              idempotencyKey: `nova:${assignment.assignmentId}`,
              provenance: {
                assignmentId: assignment.assignmentId,
                outcome: validated.outcome,
                provider: validated.provenance.provider,
                model: validated.provenance.model,
                transport: validated.provenance.transport,
                billingPolicy: validated.provenance.billingPolicy,
                executionClaim: validated.provenance.executionClaim,
                completedAt: validated.completedAt,
                contextReferencesUsed: validated.contextReferencesUsed,
              },
            });
          }
          return { assignment: completion.assignment, result: validated, created: completion.created };
        });
        return toolSuccess(completed);
      } catch (error) {
        return toolFailure(error);
      }
    },
  );

  return server;
}

export async function POST(request: Request): Promise<Response> {
  if (!isAllowedOrigin(request)) return privateError("This MCP request origin was not accepted.", 403);
  if (!/^Bearer\s+[^\s]+$/i.test(request.headers.get("authorization")?.trim() ?? "")) {
    return unauthorized(request, "A valid OAuth bearer token is required.");
  }
  if ((request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return privateError("MCP requests must use application/json.", 415);
  }
  const accept = (request.headers.get("accept") ?? "").toLowerCase();
  if (!accept.includes("application/json") || !accept.includes("text/event-stream")) {
    return privateError("MCP clients must accept application/json and text/event-stream.", 406);
  }

  let identity: Awaited<ReturnType<typeof authenticateNeonUser>>;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    return message.includes("invalid or expired")
      ? unauthorized(request, "The OAuth bearer token is invalid or expired.")
      : privateError("OAuth verification is temporarily unavailable.", 503);
  }
  if (!identity) return unauthorized(request, "A valid OAuth bearer token is required.");
  if (!identity.oauthClientId) return privateError("The MCP endpoint accepts approved OAuth clients only.", 403);

  const tenantId = request.headers.get(TENANT_HEADER)?.trim() ?? "";
  const workspaceId = request.headers.get(WORKSPACE_HEADER)?.trim() ?? "";
  if (!UUID_PATTERN.test(tenantId) || !UUID_PATTERN.test(workspaceId)) {
    return privateError("A valid authenticated tenant and workspace selection is required.", 400);
  }

  let body: string;
  try {
    body = await readBoundedRequestText(request, MAX_MCP_REQUEST_BYTES);
  } catch (error) {
    return privateError(
      error instanceof RequestBodyTooLargeError ? "The MCP request exceeds the 64 KB limit." : "The MCP request body is invalid.",
      error instanceof RequestBodyTooLargeError ? 413 : 400,
    );
  }
  if (!body) return privateError("The MCP request body is required.", 400);

  const forwardedRequest = new Request(request.url, {
    method: "POST",
    headers: request.headers,
    body,
  });
  const scope: McpScope = { userSubject: identity.userSubject, tenantId, workspaceId };
  const handler = createMcpHandler(() => createApprenticeMcpServer(identity!, scope));
  try {
    const response = await handler.fetch(forwardedRequest);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "private, no-store");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  } catch {
    return privateError("The MCP request could not be processed.", 400);
  }
}
