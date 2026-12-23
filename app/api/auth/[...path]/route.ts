import { getNeonAuth } from "../../../../lib/auth/server";

export const runtime = "nodejs";

type AuthHandlers = ReturnType<ReturnType<typeof getNeonAuth>["handler"]>;

function privateAuthResponse(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Pragma", "no-cache");
  return response;
}

export const GET: AuthHandlers["GET"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().GET(...args));
export const POST: AuthHandlers["POST"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().POST(...args));
export const PUT: AuthHandlers["PUT"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().PUT(...args));
export const DELETE: AuthHandlers["DELETE"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().DELETE(...args));
export const PATCH: AuthHandlers["PATCH"] = async (...args) =>
  privateAuthResponse(await getNeonAuth().handler().PATCH(...args));
