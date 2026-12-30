import { getNeonAuth } from "../../../../lib/auth/server";

export const runtime = "nodejs";

type AuthHandlers = ReturnType<ReturnType<typeof getNeonAuth>["handler"]>;

export const GET: AuthHandlers["GET"] = (...args) => getNeonAuth().handler().GET(...args);
export const POST: AuthHandlers["POST"] = (...args) => getNeonAuth().handler().POST(...args);
export const PUT: AuthHandlers["PUT"] = (...args) => getNeonAuth().handler().PUT(...args);
export const DELETE: AuthHandlers["DELETE"] = (...args) => getNeonAuth().handler().DELETE(...args);
export const PATCH: AuthHandlers["PATCH"] = (...args) => getNeonAuth().handler().PATCH(...args);
