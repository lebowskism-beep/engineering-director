import { authenticateNeonUser, isApprovedNeonOAuthClientId } from "../../../../../src/auth/neon-managed-auth";
import { withAuthenticatedWorkspaceTransaction, WorkspaceAccessError } from "../../../../../src/db/workspace-transaction.js";
import {
  createExternalAgentGrant,
  listExternalAgentGrants,
  EXTERNAL_AGENT_CAPABILITIES,
} from "../../../../../src/db/external-agent-grants.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../src/security/read-bounded-request-text.js";
import { TenantSelectionError } from "../../../../../src/web/tenant-context.js";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function reply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}
function sameOriginOrNativeBearer(request: Request): boolean {
  if (/^Bearer\s+[^\s]+$/i.test(request.headers.get("authorization")?.trim() ?? "")) return true;
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try { return new URL(origin).origin === new URL(request.url).origin; } catch { return false; }
}
async function firstPartyIdentity(request: Request):
  Promise<{ ok: false; response: Response } | { ok: true; identity: NonNullable<Awaited<ReturnType<typeof authenticateNeonUser>>> }> {
  const identity = await authenticateNeonUser(request);
  if (!identity) return { ok: false, response: reply({ error: "Sign in to continue." }, 401) };
  if (identity.oauthClientId !== undefined) return { ok: false, response: reply({ error: "Only a first-party signed-in user can approve or manage external-agent access." }, 403) };
  return { ok: true, identity };
}

export async function GET(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return reply({ error: "This request was not accepted." }, 403);
  let auth: Awaited<ReturnType<typeof firstPartyIdentity>>;
  try { auth = await firstPartyIdentity(request); }
  catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }
  if (!auth.ok) return auth.response;
  const { workspaceId } = await context.params;
  if (!UUID.test(workspaceId)) return reply({ error: "A valid workspace identifier is required." }, 400);
  try {
    const grants = await withAuthenticatedWorkspaceTransaction({
      userSubject: auth.identity.userSubject,
      tenantId: request.headers.get(TENANT_HEADER),
      workspaceId,
    }, (client, access) => listExternalAgentGrants(client, {
      tenantId: access.tenantId, workspaceId, actorSubject: auth.identity.userSubject,
    }));
    return reply({ grants });
  } catch (error) {
    if (error instanceof TenantSelectionError || error instanceof WorkspaceAccessError) return reply({ error: "The selected workspace is unavailable." }, 403);
    return reply({ error: "External-agent grants could not be listed." }, 503);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ workspaceId: string }> },
): Promise<Response> {
  if (!sameOriginOrNativeBearer(request)) return reply({ error: "This request was not accepted." }, 403);
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return reply({ error: "A JSON request is required." }, 415);
  let auth: Awaited<ReturnType<typeof firstPartyIdentity>>;
  try { auth = await firstPartyIdentity(request); }
  catch { return reply({ error: "Sign-in verification is temporarily unavailable." }, 503); }
  if (!auth.ok) return auth.response;
  const { workspaceId } = await context.params;
  if (!UUID.test(workspaceId)) return reply({ error: "A valid workspace identifier is required." }, 400);
  let body: unknown;
  try { body = JSON.parse(await readBoundedRequestText(request, 4096)); }
  catch (error) {
    return reply({ error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." }, error instanceof RequestBodyTooLargeError ? 413 : 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) return reply({ error: "A grant request is required." }, 400);
  const value = body as Record<string, unknown>;
  const keys = Object.keys(value);
  const capabilities = value.capabilities;
  if (keys.some(key => !["oauthClientId", "capabilities", "expiresInMs"].includes(key)) ||
      typeof value.oauthClientId !== "string" || !Array.isArray(capabilities) ||
      capabilities.some((item: unknown) => typeof item !== "string") ||
      (value.expiresInMs !== undefined && typeof value.expiresInMs !== "number")) {
    return reply({ error: "The grant request contains invalid fields." }, 400);
  }
  if (!isApprovedNeonOAuthClientId(value.oauthClientId)) return reply({ error: "That OAuth client is not approved by this Apprentice deployment." }, 400);
  try {
    const grant = await withAuthenticatedWorkspaceTransaction({
      userSubject: auth.identity.userSubject,
      tenantId: request.headers.get(TENANT_HEADER),
      workspaceId,
    }, async (client, access) => {
      if (access.role !== "owner" && access.role !== "admin") return null;
      if ((capabilities as unknown[]).some((item) => typeof item !== "string" || !EXTERNAL_AGENT_CAPABILITIES.includes(item as typeof EXTERNAL_AGENT_CAPABILITIES[number]))) {
        throw new Error("Invalid capability.");
      }
      return createExternalAgentGrant(client, {
        tenantId: access.tenantId, workspaceId,
        actorSubject: auth.identity.userSubject,
        oauthClientId: value.oauthClientId as string,
        capabilities: capabilities as string[],
        ...(typeof value.expiresInMs === "number" ? { expiresInMs: value.expiresInMs } : {}),
      });
    });
    if (!grant) return reply({ error: "Only workspace owners and admins can approve external-agent access." }, 403);
    return reply({ grant }, 201);
  } catch (error) {
    if (error instanceof TenantSelectionError || error instanceof WorkspaceAccessError) return reply({ error: "The selected workspace is unavailable." }, 403);
    const message = error instanceof Error ? error.message : "";
    if (/capabilities|expiry|invalid capability/i.test(message)) return reply({ error: "The requested capabilities or expiry are invalid." }, 400);
    return reply({ error: "The external-agent grant could not be created." }, 503);
  }
}
