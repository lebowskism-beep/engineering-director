import { randomUUID, timingSafeEqual } from "node:crypto";
import type { DatabaseTransactionClient } from "../../../../src/db/transaction.js";
import { withDatabaseTransactionContext } from "../../../../src/db/transaction.js";
import { createSpritesExecProcessAdapter } from "../../../../src/sandbox/sprites/exec-process-adapter.js";
import {
  createNodeSpritesWebSocketFactory,
  createSpritesWebSocketConnector,
} from "../../../../src/sandbox/sprites/websocket-connector.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

const ENABLED_ENV = "ED_SPRITES_TERMINATION_RECONCILER_ENABLED";
const AUTH_TOKEN_ENV = "ED_SPRITES_TERMINATION_RECONCILER_TOKEN";
const SPRITES_TOKEN_ENV = "SPRITES_API_TOKEN";

function privateJson(body: unknown, status = 200): Response {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Pragma": "no-cache",
    },
  });
}

function isAuthorized(request: Request): boolean {
  const expected = process.env[AUTH_TOKEN_ENV];
  const authorization = request.headers.get("authorization");
  if (
    !expected ||
    expected.length < 32 ||
    expected.length > 4096 ||
    /[\r\n]/.test(expected) ||
    !authorization?.startsWith("Bearer ")
  ) {
    return false;
  }
  const supplied = Buffer.from(authorization.slice("Bearer ".length), "utf8");
  const configured = Buffer.from(expected, "utf8");
  return supplied.byteLength === configured.byteLength &&
    timingSafeEqual(supplied, configured);
}

/**
 * Bounded, operator-triggered worker entry point for durable Sprites process
 * termination intents. It does not provision Sprites or enable customer
 * execution. A scheduler may call it only after an operator explicitly enables
 * the route and configures its dedicated bearer token.
 */
export async function POST(request: Request): Promise<Response> {
  if (process.env[ENABLED_ENV] !== "true") {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (!isAuthorized(request)) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }

  const spritesToken = process.env[SPRITES_TOKEN_ENV];
  if (!spritesToken || spritesToken.length > 8192) {
    return privateJson({ error: "The termination worker is not configured." }, 503);
  }

  try {
    const connector = createSpritesWebSocketConnector({
      token: spritesToken,
      webSocketFactory: createNodeSpritesWebSocketFactory(),
    });
    const withServiceTransaction = <T>(
      work: (client: DatabaseTransactionClient) => Promise<T>,
    ) => withDatabaseTransactionContext(
      { kind: "service", service: "sprites-termination-reconciler" },
      work,
    );
    const adapter = createSpritesExecProcessAdapter({
      connector,
      withTransaction: withServiceTransaction,
      workerId: `termination-reconciler-${randomUUID()}`,
    });
    const result = await adapter.reconcileTerminations({ limit: 10 });
    return privateJson({ ok: true, ...result });
  } catch {
    return privateJson({ error: "Termination reconciliation could not be completed." }, 503);
  }
}
