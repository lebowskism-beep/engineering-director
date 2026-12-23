import { isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import { claimUnrealBridgeCommand } from "../../../../../../src/db/unreal-bridge-commands";
import { withDatabaseTransaction } from "../../../../../../src/db/transaction";
import { authorizeUnrealBridgeCompanionRequest } from "../../../../../../src/unreal/bridge-authorization";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_BODY_BYTES = 20 * 1024;

function reply(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function sameOriginWhenPresent(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

async function readBoundedJson(request: Request): Promise<unknown | null> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    const parsed = Number(length);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_BODY_BYTES) return null;
  }
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let total = 0;
  let text = "";
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > MAX_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Authenticated companion poll. The signed poll-commands request proves device
 * possession; the transaction consumes its nonce and claims at most one
 * currently authorized command for that exact tenant/device.
 *
 * This endpoint only transports a typed command envelope. It does not execute
 * local work, accept caller-supplied paths, or expose arbitrary process access.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) return reply({ error: "Request rejected." }, 403);
  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return reply({ error: "A valid tenant binding is required." }, 400);
  }
  const body = await readBoundedJson(request);
  if (body === null) return reply({ error: "The signed poll request is invalid or too large." }, 400);

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const authorization = await authorizeUnrealBridgeCompanionRequest(client, tenantId, body);
      if (!authorization.ok) return { ok: false as const, reason: authorization.reason };
      if (authorization.request.command !== "poll-commands") {
        return { ok: false as const, reason: "invalid_envelope" as const };
      }
      const command = await claimUnrealBridgeCommand(
        client,
        tenantId,
        authorization.request.deviceId,
      );
      return { ok: true as const, command };
    });
    if (!result.ok) {
      switch (result.reason) {
        case "invalid_tenant":
        case "invalid_envelope":
          return reply({ error: "The signed companion poll request is invalid." }, 400);
        case "device_not_authorized":
          return reply({ error: "The paired device is not active in this tenant." }, 403);
        case "invalid_signature":
          return reply({ error: "The companion poll request could not be authenticated." }, 401);
        case "replayed_request":
          return reply({ error: "The companion poll request has already been used." }, 409);
        case "grant_denied":
          return reply({ error: "The companion request is not authorized." }, 403);
        case "storage_unavailable":
          return reply({ error: "The companion command queue is temporarily unavailable." }, 503);
        case "invalid_actor":
          return reply({ error: "The companion poll request is invalid." }, 400);
      }
    }
    return reply({
      polled: true,
      commands: result.command ? [{
        commandId: result.command.commandId,
        projectId: result.command.projectId,
        grantId: result.command.grantId,
        operation: result.command.operation,
        expiresAt: result.command.expiresAt,
        attempt: result.command.attempt,
      }] : [],
    });
  } catch {
    return reply({ error: "The companion command queue is temporarily unavailable." }, 503);
  }
}
