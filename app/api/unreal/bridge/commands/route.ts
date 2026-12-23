import { randomUUID } from "node:crypto";
import { authenticateNeonUser } from "../../../../../src/auth/neon-managed-auth";
import { isValidTenantId } from "../../../../../src/db/tenant-memberships";
import { withDatabaseTransaction } from "../../../../../src/db/transaction";
import {
  cancelUnrealBridgeCommand,
  enqueueUnrealBridgeDiscoveryCommand,
  listUnrealBridgeCommands,
} from "../../../../../src/db/unreal-bridge-commands";

const TENANT_HEADER = "x-engineering-director-tenant";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 1024;
const COMMAND_TTL_MS = 2 * 60 * 1000;

function reply(body: Record<string, unknown>, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function sameOriginWhenPresent(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

async function readBody(request: Request): Promise<unknown | null> {
  const length = request.headers.get("content-length");
  if (length !== null) {
    const parsed = Number(length);
    if (!Number.isSafeInteger(parsed) || parsed < 0) return null;
    if (parsed > MAX_BODY_BYTES) return null;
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

async function authenticateManager(request: Request): Promise<
  | { readonly ok: true; readonly userSubject: string; readonly tenantId: string }
  | { readonly ok: false; readonly response: Response }
> {
  if (!sameOriginWhenPresent(request)) return { ok: false, response: reply({ error: "Request rejected." }, 403) };
  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const unauthorized = error instanceof Error && error.message.includes("invalid or expired");
    return { ok: false, response: reply({ error: unauthorized ? "Sign-in has expired." : "Sign-in verification is unavailable." }, unauthorized ? 401 : 503) };
  }
  if (!identity) return { ok: false, response: reply({ error: "Sign in to manage companion commands." }, 401) };
  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) return { ok: false, response: reply({ error: "Select a valid tenant." }, 400) };
  return { ok: true, userSubject: identity.userSubject, tenantId };
}

function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && Object.keys(value).every((key) => keys.includes(key));
}

/** Queue one short-lived, read-only project discovery request. */
export async function POST(request: Request): Promise<Response> {
  const auth = await authenticateManager(request);
  if (!auth.ok) return auth.response;
  const body = await readBody(request);
  if (!exactObject(body, ["projectId", "deviceId", "grantId"]) ||
      typeof body.projectId !== "string" || !UUID_PATTERN.test(body.projectId) ||
      typeof body.deviceId !== "string" || !UUID_PATTERN.test(body.deviceId) ||
      typeof body.grantId !== "string" || !UUID_PATTERN.test(body.grantId)) {
    return reply({ error: "Valid project, device, and discovery grant IDs are required." }, 400);
  }
  const commandId = randomUUID();
  try {
    const result = await withDatabaseTransaction(async (client) => enqueueUnrealBridgeDiscoveryCommand(client, {
      tenantId: auth.tenantId,
      projectId: body.projectId as string,
      deviceId: body.deviceId as string,
      grantId: body.grantId as string,
      commandId,
      requestedBySubject: auth.userSubject,
      expiresAt: Date.now() + COMMAND_TTL_MS,
    }));
    if (!result) return reply({ error: "The active owner/admin, project, device, and discovery grant could not be verified." }, 403);
    return reply({ queued: true, commandId: result, expiresInMs: COMMAND_TTL_MS }, 202);
  } catch {
    return reply({ error: "The discovery command could not be queued." }, 503);
  }
}

/** Cancel one pending or claimed command under active owner/admin scope. */
export async function DELETE(request: Request): Promise<Response> {
  const auth = await authenticateManager(request);
  if (!auth.ok) return auth.response;
  const body = await readBody(request);
  if (!exactObject(body, ["commandId"]) ||
      typeof body.commandId !== "string" || !UUID_PATTERN.test(body.commandId)) {
    return reply({ error: "A valid command ID is required." }, 400);
  }
  try {
    const cancelled = await withDatabaseTransaction((client) =>
      cancelUnrealBridgeCommand(client, auth.tenantId, body.commandId as string, auth.userSubject));
    if (!cancelled) return reply({ error: "The pending command was not found or cannot be cancelled." }, 404);
    return reply({ cancelled: true, commandId: body.commandId });
  } catch {
    return reply({ error: "The discovery command could not be cancelled." }, 503);
  }
}

/** List recent command state and bounded metadata results for an active owner/admin. */
export async function GET(request: Request): Promise<Response> {
  const auth = await authenticateManager(request);
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const projectId = url.searchParams.get("projectId") ?? undefined;
  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 20 : Number(rawLimit);
  if ((projectId !== undefined && !UUID_PATTERN.test(projectId)) ||
      !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return reply({ error: "The command history filter is invalid." }, 400);
  }
  try {
    const commands = await withDatabaseTransaction((client) =>
      listUnrealBridgeCommands(client, auth.tenantId, auth.userSubject, projectId, limit));
    if (!commands) return reply({ error: "Active owner/admin membership is required." }, 403);
    return reply({ commands });
  } catch {
    return reply({ error: "The discovery command history is unavailable." }, 503);
  }
}

