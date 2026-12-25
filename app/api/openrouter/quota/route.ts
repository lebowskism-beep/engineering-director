import { authenticateNeonUser } from "../../../../src/auth/neon-managed-auth";
import { readOpenRouterFreeQuota } from "../../../../src/ai/openrouter-model-provider";

function privateJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

/** Returns account-wide OpenRouter free-model quota to the signed-in operator. */
export async function GET(request: Request): Promise<Response> {
  let identity: { userSubject: string } | null;
  try {
    identity = await authenticateNeonUser(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const unauthorized = message.includes("invalid or expired");
    return privateJson({ error: unauthorized ? "Your sign-in has expired. Sign in again." : "Sign-in verification is temporarily unavailable." }, unauthorized ? 401 : 503);
  }
  if (!identity) return privateJson({ error: "Sign in to inspect model quota." }, 401);

  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return privateJson({ available: false, reason: "not_configured" });
  try {
    const quota = await readOpenRouterFreeQuota(apiKey);
    return privateJson({ available: true, ...quota });
  } catch {
    return privateJson({ available: false, reason: "quota_unavailable" }, 503);
  }
}