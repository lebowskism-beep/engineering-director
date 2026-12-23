import { isValidTenantId } from "../../../../../../src/db/tenant-memberships";
import { finishUnrealBridgeCommand } from "../../../../../../src/db/unreal-bridge-commands";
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

/** Accept a signed result only for the exact claimed command/project/grant scope. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) return reply({ error: "Request rejected." }, 403);
  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return reply({ error: "A valid tenant binding is required." }, 400);
  }
  const body = await readBoundedJson(request);
  if (body === null) return reply({ error: "The signed command result is invalid or too large." }, 400);

  try {
    const result = await withDatabaseTransaction(async (client) => {
      const authorization = await authorizeUnrealBridgeCompanionRequest(client, tenantId, body);
      if (!authorization.ok) return { ok: false as const, reason: authorization.reason };
      if (authorization.request.command !== "report-command-result") {
        return { ok: false as const, reason: "invalid_envelope" as const };
      }
      const outcome = authorization.request.outcome;
      const finished = await finishUnrealBridgeCommand(
        client,
        tenantId,
        authorization.request.deviceId,
        authorization.request.commandId,
        authorization.request.projectId,
        authorization.request.grantId,
        outcome.status === "completed"
          ? { ok: true, result: outcome.report }
          : { ok: false, failureCode: outcome.failureCode },
      );
      if (!finished) return { ok: false as const, reason: "command_not_claimed" as const };
      return {
        ok: true as const,
        commandId: authorization.request.commandId,
        state: outcome.status,
      };
    });

    if (!result.ok) {
      switch (result.reason) {
        case "invalid_tenant":
        case "invalid_envelope":
        case "invalid_actor":
          return reply({ error: "The signed command result is invalid." }, 400);
        case "device_not_authorized":
        case "grant_denied":
          return reply({ error: "The paired device or discovery grant is no longer authorized." }, 403);
        case "invalid_signature":
          return reply({ error: "The companion result could not be authenticated." }, 401);
        case "replayed_request":
          return reply({ error: "The companion result has already been used." }, 409);
        case "storage_unavailable":
          return reply({ error: "The command result could not be stored." }, 503);
        case "command_not_claimed":
          return reply({ error: "The command lease expired or the command scope no longer matches." }, 409);
      }
    }
    return reply({ accepted: true, commandId: result.commandId, state: result.state });
  } catch {
    return reply({ error: "The command result could not be stored." }, 503);
  }
}
