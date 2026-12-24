import { generateText } from "ai";
import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import { findActiveTenantMembership, isValidTenantId } from "../../../../src/db/tenant-memberships";
import { withDatabaseAdvisoryLock, withDatabaseTransaction } from "../../../../src/db/transaction";
import { createLocalAgentModelSelection } from "../../../../src/ai/local-model-provider";
import { createOpenWeightAgentModelSelection } from "../../../../src/ai/open-weight-model-provider";
import { probeOllamaModel } from "../../../../src/ai/local-model-runtime";
import {
  buildScreenshotAnalysisPrompt,
  hasLocalVisionCapability,
  ScreenshotInputError,
  validateScreenshotImages,
} from "../../../../src/ai/screenshot-input";

export const runtime = "nodejs";

const TENANT_HEADER = "x-engineering-director-tenant";
const WORKSPACE_HEADER = "x-engineering-director-workspace";
const MAX_REQUEST_BYTES = 4_000_000;
const WORKSPACE_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class RequestBodyTooLargeError extends Error {}

async function readBoundedBody(request: Request, maximumBytes: number): Promise<string> {
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let byteLength = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      byteLength += value.byteLength;
      if (byteLength > maximumBytes) {
        try {
          await reader.cancel();
        } catch {
          // The size rejection remains authoritative if stream cancellation fails.
        }
        throw new RequestBodyTooLargeError();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

function privateJson(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store", ...extraHeaders },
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

function decodeImage(value: unknown): { mimeType: string; bytes: Uint8Array } {
  if (
    typeof value !== "object" ||
    value === null ||
    typeof (value as Record<string, unknown>).mimeType !== "string" ||
    typeof (value as Record<string, unknown>).base64 !== "string"
  ) {
    throw new ScreenshotInputError("invalid_images", "A screenshot attachment is invalid.");
  }
  const { mimeType, base64 } = value as { mimeType: string; base64: string };
  if (
    base64.length === 0 ||
    base64.length > 2_700_000 ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
  ) {
    throw new ScreenshotInputError("invalid_image_data", "A screenshot attachment is not valid base64 image data.");
  }
  const bytes = new Uint8Array(Buffer.from(base64, "base64"));
  if (Buffer.from(bytes).toString("base64") !== base64) {
    throw new ScreenshotInputError("invalid_image_data", "A screenshot attachment is not valid base64 image data.");
  }
  return { mimeType, bytes };
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) {
    return privateJson({ error: "This request was not accepted." }, 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON screenshot request is required." }, 415);
  }

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
    return privateJson({ error: "The combined screenshot upload is too large." }, 413);
  }

  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const unauthorized = message.includes("invalid or expired");
    return privateJson({
      error: unauthorized
        ? "Your sign-in has expired. Sign in again."
        : "Sign-in verification is temporarily unavailable.",
    }, unauthorized ? 401 : 503);
  }
  if (!identity) return privateJson({ error: "Sign in before attaching screenshots." }, 401);

  let rawBody: string;
  try {
    rawBody = await readBoundedBody(request, MAX_REQUEST_BYTES);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return privateJson({ error: "The combined screenshot upload is too large." }, 413);
    }
    return privateJson({ error: "The screenshot request could not be read." }, 400);
  }

  const tenantId = request.headers.get(TENANT_HEADER) ?? "";
  const workspaceId = request.headers.get(WORKSPACE_HEADER) ?? "";
  if (!isValidTenantId(tenantId) || !WORKSPACE_ID_PATTERN.test(workspaceId)) {
    return privateJson({ error: "Select a valid organization and workspace first." }, 400);
  }

  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return privateJson({ error: "The screenshot request is not valid JSON." }, 400);
  }
  if (
    typeof body !== "object" ||
    body === null ||
    Array.isArray(body) ||
    !Array.isArray((body as Record<string, unknown>).images)
  ) {
    return privateJson({ error: "Attach at least one screenshot." }, 400);
  }
  const record = body as Record<string, unknown>;
  const instruction = typeof record.instruction === "string" ? record.instruction : "";
  if (instruction.length > 8_000) {
    return privateJson({ error: "The screenshot instruction is too long." }, 400);
  }

  try {
    const authorized = await withDatabaseTransaction(async (client) => {
      const membership = await findActiveTenantMembership(client, tenantId, identity!.userSubject);
      if (!membership) return false;
      const result = await client.query(
        `SELECT workspace.id
         FROM app.workspaces AS workspace
         INNER JOIN app.tenant_memberships AS membership
           ON membership.tenant_id = workspace.tenant_id
         INNER JOIN app.tenants AS tenant
           ON tenant.id = workspace.tenant_id
         WHERE workspace.id = $1::uuid
           AND workspace.tenant_id = $2::uuid
           AND workspace.status = 'active'
           AND membership.user_subject = $3
           AND membership.status = 'active'
           AND tenant.status = 'active'
         LIMIT 1
         FOR SHARE OF workspace, membership, tenant`,
        [workspaceId, tenantId, identity!.userSubject],
      );
      return result.rows.length === 1;
    });
    if (!authorized) {
      return privateJson({ error: "You do not have access to the selected workspace." }, 403);
    }
  } catch {
    return privateJson({ error: "Workspace access could not be verified." }, 503);
  }

  let images;
  try {
    const decoded = (record.images as unknown[]).map(decodeImage);
    images = validateScreenshotImages(decoded);
  } catch (error) {
    if (error instanceof ScreenshotInputError) {
      const status = error.code === "image_too_large" || error.code === "total_too_large" || error.code === "image_dimensions_too_large" ? 413 : 400;
      return privateJson({ error: error.message, code: error.code }, status);
    }
    return privateJson({ error: "A screenshot attachment is invalid." }, 400);
  }

  // Vision uses only the explicitly configured local Ollama model, independently of the text-agent route.
  const configuredBaseUrl = process.env.ED_LOCAL_MODEL_BASE_URL;
  const configuredModel = process.env.ED_LOCAL_MODEL_ID;
  const configuredContextWindow = process.env.ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS;
  if (
    process.env.ED_OPEN_WEIGHT_VISION_ENABLED !== "true" &&
    (
      process.env.ED_LOCAL_MODEL_PROVIDER !== "ollama" ||
      !configuredBaseUrl ||
      !configuredModel ||
      !configuredContextWindow
    )
  ) {
    return privateJson({
      error: "The local vision model is not configured on this server. No hosted provider was contacted.",
      code: "local_vision_unavailable",
    }, 503);
  }

  try {
    const locked = await withDatabaseAdvisoryLock(
      "vision:tenant:" + tenantId,
      async () => {
    // Hosted Qwen vision is an explicit, metered opt-in. It requires the same
    // separately gated open-weight text route and never activates by default.
    if (process.env.ED_OPEN_WEIGHT_VISION_ENABLED === "true") {
      if (
        process.env.ENGINEERING_DIRECT_MODEL_ROUTING !== "open-weight" ||
        process.env.ED_OPEN_WEIGHT_MODEL_ENABLED !== "true"
      ) {
        return privateJson({
          error: "Hosted vision requires the explicitly enabled open-weight model route.",
          code: "hosted_vision_not_enabled",
        }, 503);
      }
      let hostedSelection: ReturnType<typeof createOpenWeightAgentModelSelection>;
      try {
        hostedSelection = createOpenWeightAgentModelSelection();
      } catch {
        return privateJson({
          error: "The hosted open-weight vision configuration is unavailable.",
          code: "hosted_vision_unavailable",
        }, 503);
      }
      const hostedResult = await generateText({
        model: hostedSelection.model,
        maxOutputTokens: 1_600,
        abortSignal: AbortSignal.timeout(45_000),
        messages: [{
          role: "user",
          content: [
            { type: "text", text: buildScreenshotAnalysisPrompt(instruction) },
            ...images.map((image) => ({
              type: "image" as const,
              image: image.bytes,
              mimeType: image.mimeType,
            })),
          ],
        }],
      });
      if (!hostedResult.text.trim()) {
        return privateJson({ error: "The vision model did not return an analysis. Try a clearer screenshot." }, 502);
      }
      return privateJson({ analysis: hostedResult.text });
    }

    let selection: ReturnType<typeof createLocalAgentModelSelection>;
    try {
      selection = createLocalAgentModelSelection();
    } catch {
      return privateJson({
        error: "The local vision model configuration is invalid. No hosted provider was contacted.",
        code: "local_vision_unavailable",
      }, 503);
    }
    if (!configuredBaseUrl || !configuredModel || !configuredContextWindow) {
      return privateJson({
        error: "The local vision model configuration is incomplete. No hosted provider was contacted.",
        code: "local_vision_unavailable",
      }, 503);
    }
    const endpoint = new URL(configuredBaseUrl);
    const readiness = await probeOllamaModel({
      baseUrl: endpoint.origin,
      model: configuredModel,
      apiKey: process.env.ED_LOCAL_MODEL_API_KEY,
    });
    if (!readiness.ok || !hasLocalVisionCapability(readiness.capabilities)) {
      return privateJson({
        error: "The configured local model must advertise both vision and tool support. No hosted provider was contacted.",
        code: "vision_capability_unavailable",
      }, 503);
    }

    const result = await generateText({
      model: selection.model,
      maxOutputTokens: 1_600,
      abortSignal: AbortSignal.timeout(45_000),
      messages: [{
        role: "user",
        content: [
          { type: "text", text: buildScreenshotAnalysisPrompt(instruction) },
          ...images.map((image) => ({
            type: "image" as const,
            image: image.bytes,
            mimeType: image.mimeType,
          })),
        ],
      }],
    });

    if (!result.text.trim()) {
      return privateJson({ error: "The vision model did not return an analysis. Try a clearer screenshot." }, 502);
    }
    return privateJson({ analysis: result.text });
      },
    );
    if (!locked.acquired) {
      return privateJson(
        { error: "Screenshot analysis is already running for this organization. Try again shortly.", code: "vision_capacity_busy" },
        429,
        { "Retry-After": "5" },
      );
    }
    return locked.value;
  } catch {
    // Provider errors may contain prompts, model output, or endpoint details. Do not log or echo them.
    return privateJson({ error: "Screenshot analysis failed. Check the local vision service and try again." }, 502);
  }
}
