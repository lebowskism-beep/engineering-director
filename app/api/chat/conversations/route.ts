import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth.js";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../src/db/workspace-transaction.js";
import { createChatConversation, listChatConversations, ChatConversationError } from "../../../../src/db/chat-conversations.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../src/security/read-bounded-request-text.js";

export const dynamic = "force-dynamic";
export const revalidate = 0;

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";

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
    const limitValue = new URL(request.url).searchParams.get("limit");
    const limit = limitValue === null ? 30 : Number(limitValue);
    const conversations = await withAuthenticatedWorkspaceTransaction(resolved.scope,
      (client, access) => listChatConversations(client, {
        tenantId: access.tenantId, workspaceId: access.workspaceId,
        userSubject: resolved.identity.userSubject, limit,
      }));
    return Response.json({ conversations }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return responseError(error); }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const resolved = await resolveScope(request);
    if ("response" in resolved && resolved.response) return resolved.response;
    const raw = await readBoundedRequestText(request, 4_096);
    let body: unknown;
    try { body = JSON.parse(raw); } catch { return Response.json({ error: "Invalid JSON body." }, { status: 400 }); }
    if (typeof body !== "object" || body === null || Array.isArray(body) ||
        (("title" in body) && typeof body.title !== "string")) {
      return Response.json({ error: "The chat request is invalid." }, { status: 400 });
    }
    const title = "title" in body ? body.title as string : undefined;
    const conversation = await withAuthenticatedWorkspaceTransaction(resolved.scope,
      (client, access) => createChatConversation(client, {
        tenantId: access.tenantId, workspaceId: access.workspaceId,
        userSubject: resolved.identity.userSubject, title,
      }));
    return Response.json({ conversation }, { status: 201, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return responseError(error); }
}
