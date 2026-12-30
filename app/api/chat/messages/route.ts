import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../src/db/workspace-transaction.js";
import { appendChatMessage, listChatMessages, ChatConversationError } from "../../../../src/db/chat-conversations.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../src/security/read-bounded-request-text.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function responseError(error: unknown): Response {
  const status = error instanceof RequestBodyTooLargeError ? 413
    : error instanceof ChatConversationError ? 400
    : error instanceof WorkspaceAccessError ? 403
    : typeof error === "object" && error !== null && "status" in error &&
      typeof error.status === "number" && error.status >= 400 && error.status <= 599
      ? error.status : 500;
  const message = status === 400 ? "The chat request is invalid."
    : status === 401 ? "Sign in to access chat."
    : status === 403 ? "The selected workspace is unavailable."
    : status === 409 ? "Choose an organization or workspace before continuing."
    : status === 413 ? "The chat request is too large."
    : "Chat is temporarily unavailable.";
  return Response.json({ error: message }, { status, headers: { "Cache-Control": "private, no-store" } });
}

async function resolveScope(request: Request) {
  const identity = await authenticateNeonUser(request);
  if (!identity) return { response: Response.json({ error: "Sign in to access chat." }, { status: 401 }) };
  const workspaceId = request.headers.get(WORKSPACE_HEADER)?.trim() ?? "";
  const tenantId = request.headers.get(TENANT_HEADER)?.trim() ?? "";
  if (!workspaceId || !tenantId) {
    return { response: Response.json({ error: "Select an organization and workspace." }, { status: 409 }) };
  }
  return { identity, scope: { userSubject: identity.userSubject, tenantId, workspaceId } };
}

export async function GET(request: Request): Promise<Response> {
  try {
    const resolved = await resolveScope(request);
    if ("response" in resolved && resolved.response) return resolved.response;
    const url = new URL(request.url);
    const conversationId = url.searchParams.get("conversationId") ?? "";
    const limitValue = url.searchParams.get("limit");
    const limit = limitValue === null ? 100 : Number(limitValue);
    if (!UUID.test(conversationId)) return Response.json({ error: "A valid conversationId is required." }, { status: 400 });
    const messages = await withAuthenticatedWorkspaceTransaction(resolved.scope,
      (client, access) => listChatMessages(client, {
        tenantId: access.tenantId, workspaceId: access.workspaceId,
        conversationId, userSubject: resolved.identity.userSubject, limit,
      }));
    return Response.json({ messages }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return responseError(error); }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const resolved = await resolveScope(request);
    if ("response" in resolved && resolved.response) return resolved.response;
    const raw = await readBoundedRequestText(request, 32_768);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return Response.json({ error: "Invalid JSON body." }, { status: 400 }); }
    if (typeof body !== "object" || body === null || Array.isArray(body) ||
        !("conversationId" in body) || typeof body.conversationId !== "string" ||
        !UUID.test(body.conversationId) ||
        !("turnId" in body) || typeof body.turnId !== "string" || !UUID.test(body.turnId) ||
        !("content" in body) || typeof body.content !== "string" ||
        !("idempotencyKey" in body) || typeof body.idempotencyKey !== "string" ||
        Object.keys(body).some((key) => !["conversationId", "turnId", "content", "idempotencyKey"].includes(key))) {
      return Response.json({ error: "The chat request is invalid." }, { status: 400 });
    }
    const result = await withAuthenticatedWorkspaceTransaction(resolved.scope,
      (client, access) => appendChatMessage(client, {
        tenantId: access.tenantId, workspaceId: access.workspaceId,
        conversationId: body.conversationId as string,
        userSubject: resolved.identity.userSubject,
        turnId: body.turnId as string, role: "user",
        content: body.content as string,
        idempotencyKey: body.idempotencyKey as string,
      }));
    return Response.json(result, { status: result.created ? 201 : 200, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return responseError(error); }
}
