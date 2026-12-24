import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import {
  DEFAULT_AGENT_MODEL,
  isSupportedAgentModel,
  type AgentModelId,
} from "../../../../src/ai/model-catalog";
import {
  getUserModelPreference,
  setUserModelPreference,
} from "../../../../src/db/model-preferences";
import { withDatabaseTransaction } from "../../../../src/db/transaction";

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
      return { response: Response.json({ error: "Sign in to continue." }, { status: 401 }) };
    }
    return { identity };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const status = message.includes("invalid or expired") ? 401 : 503;
    return {
      response: Response.json(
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
    const modelId = await withDatabaseTransaction((client) =>
      getUserModelPreference(client, auth.identity.userSubject),
    );
    return Response.json({ modelId, defaultModelId: DEFAULT_AGENT_MODEL });
  } catch {
    return Response.json({ error: "Your model preference could not be loaded." }, { status: 503 });
  }
}

export async function PUT(request: Request): Promise<Response> {
  if (!sameOrigin(request)) {
    return Response.json({ error: "This request was not accepted." }, { status: 403 });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ error: "A JSON request is required." }, { status: 415 });
  }
  const auth = await identityOrResponse(request);
  if (auth.response) return auth.response;

  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 2048) {
      return Response.json({ error: "The request is too large." }, { status: 413 });
    }
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "The request body is invalid." }, { status: 400 });
  }
  const modelId = typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>).modelId
    : undefined;
  if (!isSupportedAgentModel(modelId)) {
    return Response.json({ error: "Choose a supported model." }, { status: 400 });
  }

  try {
    const saved = await withDatabaseTransaction((client) =>
      setUserModelPreference(client, {
        userSubject: auth.identity.userSubject,
        modelId: modelId as AgentModelId,
      }),
    );
    return Response.json({ modelId: saved });
  } catch {
    return Response.json({ error: "Your model preference could not be saved." }, { status: 503 });
  }
}
