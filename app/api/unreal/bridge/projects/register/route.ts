import { randomUUID } from "node:crypto";
import { isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import { registerUnrealBridgeProject } from "../../../../../../src/db/unreal-bridge";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import { authorizeUnrealBridgeCompanionRequest } from "../../../../../../src/unreal/bridge-authorization";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_BODY_BYTES = 20 * 1024;

function response(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

function sameOriginWhenPresent(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

async function readBoundedJson(request: Request): Promise<
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413 }
> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (!Number.isSafeInteger(parsedLength) || parsedLength < 0) return { ok: false, status: 400 };
    if (parsedLength > MAX_BODY_BYTES) return { ok: false, status: 413 };
  }
  if (!request.body) return { ok: false, status: 400 };

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let totalBytes = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400 };
  } finally {
    reader.releaseLock();
  }
}

/**
 * Register opaque project metadata from a paired local companion.
 * The signed protocol accepts a display name only; local filesystem paths,
 * shell commands, and arbitrary project contents are never accepted here.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) return response({ error: "Request rejected." }, 403);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return response({ error: "Select a valid tenant." }, 400);
  }

  const body = await readBoundedJson(request);
  if (!body.ok) {
    return response(
      { error: body.status === 413 ? "Request body is too large." : "Request body is invalid." },
      body.status,
    );
  }

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const authorization = await authorizeUnrealBridgeCompanionRequest(
        client,
        tenantId,
        body.value,
      );
      if (!authorization.ok) return { ok: false as const, reason: authorization.reason };
      if (authorization.request.command !== "register-project") {
        return { ok: false as const, reason: "invalid_envelope" as const };
      }
      const project = await registerUnrealBridgeProject(client, {
        tenantId,
        deviceId: authorization.request.deviceId,
        projectId: randomUUID(),
        displayName: authorization.request.displayName,
      });
      if (!project) return { ok: false as const, reason: "device_not_authorized" as const };
      return { ok: true as const, project };
    });

    if (!result.ok) {
      switch (result.reason) {
        case "invalid_tenant":
        case "invalid_envelope":
          return response({ error: "The companion project registration request is invalid." }, 400);
        case "device_not_authorized":
        case "grant_denied":
          return response({ error: "The paired device is not authorized for this tenant." }, 403);
        case "invalid_signature":
          return response({ error: "The companion request could not be authenticated." }, 401);
        case "replayed_request":
          return response({ error: "The companion request has already been used." }, 409);
        case "storage_unavailable":
          return response({ error: "Project registration is temporarily unavailable." }, 503);
        case "invalid_actor":
          return response({ error: "The companion request is invalid." }, 400);
      }
    }

    return response({
      registered: true,
      projectId: result.project.projectId,
      displayName: result.project.displayName,
    }, 201);
  } catch {
    return response({ error: "Project registration is temporarily unavailable." }, 503);
  }
}
