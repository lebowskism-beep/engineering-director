import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../src/security/read-bounded-request-text.js";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
  type AgentModelId,
} from "../../../../src/ai/model-catalog";
import {
  getUserModelPreference,
  setUserModelPreference,
} from "../../../../src/db/model-preferences";
import { withDatabaseTransactionContext } from "../../../../src/db/transaction";
import { hasActivePaidModelSubscription } from "../../../../src/ai/paid-model-entitlement";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  return Response.json(body, { ...init, headers });
}

function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).origin === new URL(request.url).origin;
  } catch {
    return false;
  }
}

async function identityOrResponse(request: Request) {
  try {
    const identity = await authenticateNeonUser(request);
    if (!identity) {
      return { response: privateJson({ error: "Sign in to continue." }, { status: 401 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: privateJson(
        { error: status === 401 ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." },
        { status },
      ),
    };
  }
}

export async function GET(request: Request): Promise<Response> {
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;
  try {
    const modelId = await withDatabaseTransactionContext(
      { kind: "subject", userSubject: auth.identity.userSubject },
      (client) => getUserModelPreference(client, auth.identity.userSubject),
    );
    return privateJson({ modelId, defaultModelId: DEFAULT_AGENT_MODEL, paidModelsEnabled: hasActivePaidModelSubscription() });
  } catch {
    return privateJson({ error: "Your model preference could not be loaded." }, { status: 503 });
  }
}

export async function PUT(request: Request): Promise<Response> {
  if (!sameOrigin(request)) {
    return privateJson({ error: "This request was not accepted." }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;

  let body: unknown;
  try {
    const raw = await readBoundedRequestText(request, 2048);
    body = JSON.parse(raw);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }
  const modelId = typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>).modelId
    : undefined;
  if (!isSupportedAgentModel(modelId)) {
    return privateJson({ error: "Choose a supported model." }, { status: 400 });
  }

  if (!hasActivePaidModelSubscription()) {
    return privateJson({ error: "Paid models are locked until an active subscription is verified." }, { status: 403 });
  }

  try {
    const saved = await withDatabaseTransactionContext(
      { kind: "subject", userSubject: auth.identity.userSubject },
      (client) => setUserModelPreference(client, {
        userSubject: auth.identity.userSubject,
        modelId: modelId as AgentModelId,
      }),
    );
    return privateJson({ modelId: saved });
  } catch {
    return privateJson({ error: "Your model preference could not be saved." }, { status: 503 });
  }
}
