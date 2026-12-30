import { authenticateNeonUser } from "../auth/neon-managed-auth.js";
import { WorkspaceAccessError } from "../db/workspace-transaction.js";
import { TenantSelectionError } from "../web/tenant-context.js";

export type VerifiedOperatorIdentity = NonNullable<Awaited<ReturnType<typeof authenticateNeonUser>>>;

export function operatorPrivateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

export function operatorSameOriginOrNativeBearer(request: Request): boolean {
  const authorization = request.headers.get("authorization")?.trim() ?? "";
  if (/^Bearer\s+[^\s]+$/i.test(authorization)) return true;
  const origin = request.headers.get("origin");
  // Safe reads do not mutate state and browsers commonly omit Origin on same-origin GETs.
  if (!origin) return request.method === "GET" || request.method === "HEAD";
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

export async function authenticateAxiomOperator(request: Request): Promise<
  { identity: VerifiedOperatorIdentity } | { response: Response }
> {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) {
      return { response: operatorPrivateJson({ error: "Sign in to continue." }, { status: 401 }) };
    }
    if (identity.oauthClientId !== undefined) {
      return { response: operatorPrivateJson({ error: "External OAuth clients cannot manage Axiom runtimes." }, { status: 403 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: operatorPrivateJson(
        { error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." },
        { status },
      ),
    };
  }
}

export function operatorTenantError(error: unknown): Response | null {
  if (error instanceof TenantSelectionError) {
    const status = error.code === "tenant_selection_required" ? 409
      : error.code === "invalid_tenant" ? 400 : 403;
    return operatorPrivateJson({ error: error.message, code: error.code }, { status });
  }
  if (error instanceof WorkspaceAccessError) {
    return operatorPrivateJson({ error: "You do not have access to an active workspace in this organization." }, { status: 403 });
  }
  return null;
}

export function operatorDatabaseError(error: unknown, fallback: string): Response {
  const code = typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code) : "";
  if (code === "42501") return operatorPrivateJson({ error: "The signed-in operator is not authorized for this Axiom runtime action." }, { status: 403 });
  if (code === "P0002") return operatorPrivateJson({ error: "The requested Axiom runtime resource was not found." }, { status: 404 });
  if (code === "22023") return operatorPrivateJson({ error: "The Axiom operator request is invalid." }, { status: 400 });
  if (code === "55000") return operatorPrivateJson({ error: "The Axiom runtime is not in a state that permits this operation." }, { status: 409 });
  return operatorPrivateJson({ error: fallback }, { status: 503 });
}
