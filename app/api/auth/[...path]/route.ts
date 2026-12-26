import { getNeonAuth } from "../../../../lib/auth/server";
import { getSafeProviderErrorDetails } from "../../../../lib/auth/provider-diagnostics";

export const runtime = "nodejs";

type AuthHandlers = ReturnType<ReturnType<typeof getNeonAuth>["handler"]>;

async function privateAuthResponse(response: Response, request: Request): Promise<Response> {
  if (!response.ok) {
    // Never log request bodies, credentials, cookies, email addresses, or raw provider messages.
    const { providerCode } = await getSafeProviderErrorDetails(response);
    console.warn("[auth-route] auth provider returned non-success response", {
      method: request.method,
      path: new URL(request.url).pathname,
      status: response.status,
      providerCode,
    });
  }

  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  headers.set("Pragma", "no-cache");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export const GET: AuthHandlers["GET"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().GET(...args), args[0]);
export const POST: AuthHandlers["POST"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().POST(...args), args[0]);
export const PUT: AuthHandlers["PUT"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().PUT(...args), args[0]);
export const DELETE: AuthHandlers["DELETE"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().DELETE(...args), args[0]);
export const PATCH: AuthHandlers["PATCH"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().PATCH(...args), args[0]);
