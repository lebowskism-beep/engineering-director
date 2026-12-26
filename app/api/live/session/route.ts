import { createHash } from "node:crypto";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../src/security/read-bounded-request-text.js";
import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import {
  findActiveTenantMembership,
  isValidTenantId,
} from "../../../../src/db/tenant-memberships";
import { withDatabaseTransactionContext } from "../../../../src/db/transaction";
import { isLiveVoiceId } from "../../../../src/voice/voice-catalog";
import { parseLiveVoiceHistory } from "../../../../src/mobile/live-voice-protocol";
import {
  createLiveVoiceSession,
  isValidLiveVoiceOffer,
  LiveVoiceProviderError,
} from "../../../../src/voice/live-session";
import {
  isHostedVoiceAvailable,
  resolveVoiceExecutionMode,
} from "../../../../src/voice/voice-mode";

const TENANT_HEADER = "x-engineering-director-tenant";
const MAX_SDP_LENGTH = 128_000;
const MAX_LIVE_SESSION_REQUEST_LENGTH = MAX_SDP_LENGTH + 24_000;

function sameOriginWhenPresent(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

function errorResponse(message: string, status: number): Response {
  return Response.json({ error: message }, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
}

export async function POST(request: Request): Promise<Response> {
  if (!sameOriginWhenPresent(request)) {
    return errorResponse("This request was not accepted.", 403);
  }
  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return errorResponse("A JSON WebRTC offer is required.", 415);
  }

  let rawBody: string;
  try {
    rawBody = await readBoundedRequestText(request, MAX_LIVE_SESSION_REQUEST_LENGTH);
  } catch (error) {
    return errorResponse(
      error instanceof RequestBodyTooLargeError
        ? "The WebRTC offer is too large."
        : "A valid JSON WebRTC offer is required.",
      error instanceof RequestBodyTooLargeError ? 413 : 400,
    );
  }

  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const unauthorized = message.includes("invalid or expired");
    return errorResponse(
      unauthorized
        ? "Your sign-in has expired. Sign in again."
        : "Sign-in verification is temporarily unavailable.",
      unauthorized ? 401 : 503,
    );
  }
  if (!identity) return errorResponse("Sign in to start a voice session.", 401);

  const tenantId = request.headers.get(TENANT_HEADER);
  if (!tenantId || !isValidTenantId(tenantId)) {
    return errorResponse("Select a valid tenant before starting a voice session.", 400);
  }

  try {
    const membership = await withDatabaseTransactionContext(
      { kind: "subject", userSubject: identity.userSubject },
      (client) => findActiveTenantMembership(client, tenantId, identity.userSubject),
    );
    if (!membership) {
      return errorResponse("You do not have access to the selected tenant.", 403);
    }
  } catch {
    return errorResponse("Tenant access could not be verified.", 503);
  }

  const voiceMode = resolveVoiceExecutionMode();
  if (voiceMode === "local") {
    return errorResponse("Local voice mode is not available on this server yet. No hosted provider was contacted.", 503);
  }
  if (voiceMode !== "hosted" || !isHostedVoiceAvailable()) {
    return errorResponse("Hosted voice is off. Select hosted mode and explicitly enable it to use a metered provider.", 503);
  }
  const apiKey = process.env.OPENAI_API_KEY!;


  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return errorResponse("A valid JSON WebRTC offer is required.", 400);
  }
  if (
    typeof body !== "object" ||
    body === null ||
    typeof (body as Record<string, unknown>).sdp !== "string" ||
    !isValidLiveVoiceOffer((body as Record<string, unknown>).sdp as string)
  ) {
    return errorResponse("A valid WebRTC audio offer is required.", 400);
  }

  const history = parseLiveVoiceHistory((body as Record<string, unknown>).history);
  if (!history) {
    return errorResponse("The saved voice transcript is invalid or too large.", 400);
  }

  const voiceValue = (body as Record<string, unknown>).voice;
  if (
    voiceValue !== undefined &&
    !isLiveVoiceId(voiceValue)
  ) {
    return errorResponse("The selected voice is invalid.", 400);
  }

  const safetyIdentifier = createHash("sha256")
    .update(`engineering-director:${identity.userSubject}`)
    .digest("hex");

  try {
    const session = await createLiveVoiceSession({
      apiKey,
      sdp: (body as Record<string, unknown>).sdp as string,
      safetyIdentifier,
      ...(typeof voiceValue === "string" ? { voice: voiceValue } : {}),
      history,
    });
    return Response.json(
      { sessionId: session.sessionId, sdp: session.answerSdp },
      { status: 201, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof LiveVoiceProviderError) {
      return errorResponse(
        "A live voice session could not be started. Try again shortly.",
        error.status === 429 ? 429 : 502,
      );
    }
    return errorResponse("A live voice session could not be started.", 502);
  }
}
