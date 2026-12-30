import { createHash } from "node:crypto";
import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../src/db/workspace-transaction.js";
import { listExternalAgentGrants } from "../../../../src/db/external-agent-grants.js";
import { appendChatMessage } from "../../../../src/db/chat-conversations.js";
import { cancelNovaChatAssignment, createNovaChatAssignment, NovaChatAssignmentStoreError } from "../../../../src/db/nova-chat-assignments.js";
import { validateNovaChatAssignment } from "../../../../src/orchestration/nova-chat-contract.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../src/security/read-bounded-request-text.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function redactSensitiveText(value: string, maxLength: number): string {
  return value.slice(0, maxLength)
    .replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|passwd|secret|authorization)\s*[:=]\s*)["']?[^\s,"'\x60]+/gi, "$1[REDACTED]")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
    .replace(/\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, "[REDACTED]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]")
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]");
}

function redactProjectContext(value: string): string {
  return redactSensitiveText(value, 1_500);
}

function sanitizeRepositoryUrl(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "Repository URL withheld (unsupported URL scheme).";
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return redactSensitiveText(url.toString(), 1_000);
  } catch {
    return "Repository URL withheld (invalid URL).";
  }
}

function errorResponse(error: unknown): Response {
  const status = error instanceof RequestBodyTooLargeError ? 413
    : error instanceof NovaChatAssignmentStoreError && error.code === "conflict" ? 409
    : error instanceof NovaChatAssignmentStoreError && error.code === "expired" ? 410
    : error instanceof NovaChatAssignmentStoreError || (error instanceof Error && /expired|dispatch clock|invalid input/i.test(error.message)) ? 400
    : error instanceof WorkspaceAccessError ? 403
    : typeof error === "object" && error !== null && "status" in error &&
      typeof error.status === "number" && error.status >= 400 && error.status <= 599
      ? error.status : 500;
  const message = status === 400 ? "The handoff request is invalid."
    : status === 401 ? "Sign in to use Nova handoff."
    : status === 403 ? "The selected workspace is unavailable."
    : status === 409 ? "This Nova handoff can no longer be cancelled."
    : status === 410 ? "This Nova handoff has expired."
    : status === 413 ? "The handoff request is too large."
    : "Nova handoff is temporarily unavailable.";
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request): Promise<Response> {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) return Response.json({ error: "Sign in to use Nova handoff." }, { status: 401 });
    if (identity.oauthClientId !== undefined) {
      return Response.json({ error: "Only a first-party signed-in user can queue a Nova handoff." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
    }
    const tenantId = request.headers.get(TENANT_HEADER)?.trim() ?? "";
    const workspaceId = request.headers.get(WORKSPACE_HEADER)?.trim() ?? "";
    if (!UUID.test(tenantId) || !UUID.test(workspaceId)) {
      return Response.json({ error: "Select an organization and workspace." }, { status: 409 });
    }

    const raw = await readBoundedRequestText(request, 64_000);
    let body: unknown;
    try { body = JSON.parse(raw); } catch {
      return Response.json({ error: "The handoff request is invalid." }, { status: 400 });
    }
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return Response.json({ error: "The handoff request is invalid." }, { status: 400 });
    }
    const value = body as Record<string, unknown>;
    if (
      typeof value.assignmentId !== "string" || !UUID.test(value.assignmentId) ||
      typeof value.correlationId !== "string" || !UUID.test(value.correlationId) ||
      typeof value.expiresAt !== "string" ||
      typeof value.conversationId !== "string" || !UUID.test(value.conversationId) ||
      typeof value.turnId !== "string" || !UUID.test(value.turnId) ||
      typeof value.idempotencyKey !== "string" ||
      typeof value.userMessage !== "string" || value.userMessage.trim().length === 0 ||
      value.userMessage.length > 24_000 ||
      Object.keys(value).some((key) => !["assignmentId", "correlationId", "expiresAt", "conversationId", "turnId", "idempotencyKey", "userMessage"].includes(key))
    ) {
      return Response.json({ error: "The handoff request is invalid." }, { status: 400 });
    }

    const expiresAtMs = Date.parse(value.expiresAt as string);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() || expiresAtMs > Date.now() + 24 * 60 * 60_000) {
      return Response.json({ error: "The handoff request is invalid." }, { status: 400 });
    }

    const assignmentId = value.assignmentId as string;
    const correlationId = value.correlationId as string;
    const safeUserMessage = redactSensitiveText(value.userMessage as string, 24_000);

    const result = await withAuthenticatedWorkspaceTransaction(
      { tenantId, workspaceId, userSubject: identity.userSubject },
      async (client, access) => {
        const grants = await listExternalAgentGrants(client, {
          tenantId: access.tenantId,
          workspaceId: access.workspaceId,
          actorSubject: identity.userSubject,
        });
        const activeGrants = grants.filter((item) =>
          item.capabilities.includes("nova.chat") &&
          item.revokedAt === null &&
          item.expiresAt > Date.now()
        );
        const activeClientIds = [...new Set(activeGrants.map((item) => item.oauthClientId))];
        if (activeClientIds.length > 1) return { kind: "ambiguous" as const };
        const grant = activeGrants[0];
        if (!grant) return null;

        const workspaceResult = await client.query(
          `SELECT repository_url AS "repositoryUrl"
           FROM app.workspaces
           WHERE tenant_id = $1::uuid AND id = $2::uuid AND status = 'active'
           LIMIT 1`,
          [access.tenantId, access.workspaceId],
        );
        const workspace = workspaceResult.rows[0] as { repositoryUrl?: unknown } | undefined;
        if (typeof workspace?.repositoryUrl !== "string") {
          throw new WorkspaceAccessError();
        }
        const context: Array<{
          kind: "project-brief" | "task-summary";
          referenceId: string;
          content: string;
          sha256: string;
        }> = [];
        const repositoryContext = `Workspace repository: ${sanitizeRepositoryUrl(workspace.repositoryUrl)}`;
        context.push({
          kind: "project-brief",
          referenceId: `workspace:${access.workspaceId}`,
          content: repositoryContext,
          sha256: createHash("sha256").update(repositoryContext, "utf8").digest("hex"),
        });

        const recentRuns = await client.query(
          `SELECT id::text AS id, project_name AS "projectName",
                  objective, status
           FROM app.agent_orchestrations
           WHERE tenant_id = $1::uuid AND workspace_id = $2::uuid
             AND project_name IS NOT NULL
           ORDER BY updated_at DESC, id ASC
           LIMIT 3`,
          [access.tenantId, access.workspaceId],
        );
        for (const value of recentRuns.rows) {
          const run = value as { id?: unknown; projectName?: unknown; objective?: unknown; status?: unknown };
          if (typeof run.id !== "string" || typeof run.status !== "string") continue;
          const projectName = typeof run.projectName === "string" ? redactProjectContext(run.projectName).slice(0, 160) : "Project";
          const objective = typeof run.objective === "string" ? redactProjectContext(run.objective) : "Objective not recorded.";
          const summary = `Recent project: ${projectName}. Objective: ${objective} Status: ${run.status}.`;
          context.push({
            kind: "task-summary",
            referenceId: `project-run:${run.id}`,
            content: summary,
            sha256: createHash("sha256").update(summary, "utf8").digest("hex"),
          });
        }

        const assignment = validateNovaChatAssignment({
          protocolVersion: 1,
          assignmentId,
          conversationId: value.conversationId,
          turnId: value.turnId,
          projectId: null,
          tenantId: access.tenantId,
          workspaceId: access.workspaceId,
          correlationId,
          idempotencyKey: value.idempotencyKey,
          laneId: "nova-chat",
          transport: "interactive-handoff",
          billingPolicy: "free-only",
          privacyClass: "project-confidential",
          userMessage: safeUserMessage,
          context,
          contextPolicy: {
            includeSecrets: false,
            includeUnrelatedProjects: false,
            maxContextBytes: 64_000,
          },
          maxResponseChars: 24_000,
          expiresAt: value.expiresAt,
        });

        await appendChatMessage(client, {
          tenantId: access.tenantId,
          workspaceId: access.workspaceId,
          conversationId: value.conversationId as string,
          userSubject: identity.userSubject,
          turnId: value.turnId as string,
          role: "user",
          content: safeUserMessage,
          idempotencyKey: `nova-user:${value.idempotencyKey as string}`,
          provenance: {
            source: "nova-chat-handoff",
            transport: "interactive-handoff",
            assignmentId,
            expiresAt: assignment.expiresAt,
          },
        });
        return {
          kind: "assignment" as const,
          value: await createNovaChatAssignment(client, {
            tenantId: access.tenantId,
            workspaceId: access.workspaceId,
            conversationId: value.conversationId as string,
            userSubject: identity.userSubject,
            oauthClientId: grant.oauthClientId,
            turnId: value.turnId as string,
            correlationId,
            idempotencyKey: value.idempotencyKey as string,
            requestPayload: assignment,
          }),
        };
      },
    );
    if (result?.kind === "ambiguous") {
      return Response.json({
        error: "More than one OAuth client has active Nova chat permission in this workspace. Revoke all but the intended client before retrying.",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    if (!result) return Response.json({ error: "An active Nova chat permission is required for this workspace." }, { status: 409 });
    const created = result.value;
    return Response.json({
      assignmentId: created.assignment.assignmentId,
      status: created.assignment.status,
      expiresAt: created.assignment.expiresAt,
      created: created.created,
      transport: "interactive-handoff",
      billingPolicy: "free-only",
    }, { status: created.created ? 201 : 200, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}


export async function DELETE(request: Request): Promise<Response> {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) return Response.json({ error: "Sign in to use Nova handoff." }, { status: 401 });
    if (identity.oauthClientId !== undefined) {
      return Response.json({ error: "Only a first-party signed-in user can cancel a Nova handoff." }, { status: 403, headers: { "Cache-Control": "private, no-store" } });
    }
    const tenantId = request.headers.get(TENANT_HEADER)?.trim() ?? "";
    const workspaceId = request.headers.get(WORKSPACE_HEADER)?.trim() ?? "";
    if (!UUID.test(tenantId) || !UUID.test(workspaceId)) {
      return Response.json({ error: "Select an organization and workspace." }, { status: 409 });
    }
    const assignmentId = new URL(request.url).searchParams.get("assignmentId")?.trim() ?? "";
    if (!UUID.test(assignmentId)) {
      return Response.json({ error: "A valid assignmentId is required." }, { status: 400 });
    }
    const result = await withAuthenticatedWorkspaceTransaction(
      { tenantId, workspaceId, userSubject: identity.userSubject },
      async (client, access) => {
        const cancellation = await cancelNovaChatAssignment(client, {
          tenantId: access.tenantId,
          workspaceId: access.workspaceId,
          assignmentId,
          userSubject: identity.userSubject,
        });
        if (cancellation.cancelled) {
          await appendChatMessage(client, {
            tenantId: access.tenantId,
            workspaceId: access.workspaceId,
            conversationId: cancellation.assignment.conversationId,
            userSubject: identity.userSubject,
            turnId: cancellation.assignment.turnId,
            role: "assistant",
            content: "You cancelled this Nova handoff.",
            idempotencyKey: `nova-cancel:${assignmentId}`,
            provenance: {
              source: "nova-chat-handoff",
              outcome: "cancelled",
              assignmentId,
            },
          });
        }
        return cancellation;
      },
    );
    return Response.json({
      assignmentId: result.assignment.assignmentId,
      status: result.assignment.status,
      cancelled: result.cancelled,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
