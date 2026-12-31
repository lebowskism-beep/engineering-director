import { createHash } from "node:crypto";
import { parseAxiomTaskCompletionRequest } from "../../../../../src/axiom/task-protocol.js";
import { authenticateAxiomRuntimeHttpRequest } from "../../../../../src/axiom/runtime-http-auth.js";
import { withAxiomDatabaseTransaction } from "../../../../../src/db/transaction.js";
import { readBoundedRequestText, RequestBodyTooLargeError } from "../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE_PATH = "/api/axiom/v1/result";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

/** Stores one task result and completes only the exact active delivery lease. */
export async function POST(request: Request): Promise<Response> {
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    return privateJson({ error: "A JSON request is required." }, { status: 415 });
  }

  let bodyText: string;
  try {
    bodyText = await readBoundedRequestText(request, 16_384);
  } catch (error) {
    return privateJson(
      { error: error instanceof RequestBodyTooLargeError ? "The request is too large." : "The request body is invalid." },
      { status: error instanceof RequestBodyTooLargeError ? 413 : 400 },
    );
  }

  const body = Buffer.from(bodyText, "utf8");
  let message;
  try {
    message = parseAxiomTaskCompletionRequest(body);
  } catch {
    return privateJson({ error: "The Axiom task completion does not match protocol version 1." }, { status: 400 });
  }

  const authentication = await authenticateAxiomRuntimeHttpRequest(request, body, ROUTE_PATH);
  if (!authentication.ok) {
    if (authentication.reason === "invalid_target") return privateJson({ error: "The request target is invalid." }, { status: 404 });
    if (authentication.reason === "unavailable") return privateJson({ error: "Axiom authentication is temporarily unavailable." }, { status: 503 });
    return privateJson({ error: "Axiom runtime authentication failed." }, { status: 401 });
  }

  try {
    const identity = authentication.identity;
    const resultBytes = Buffer.from(JSON.stringify(message.result), "utf8");
    const resultDigest = createHash("sha256").update(resultBytes).digest("hex");
    const result = await withAxiomDatabaseTransaction((client) =>
      client.query(
        `SELECT axiom_private.complete_task_for_axiom(
          $1::uuid, $2::text, $3::uuid, $4::text, $5::text,
          $6::uuid, $7::uuid, $8::text, $9::bigint,
          $10::bytea, $11::jsonb, $12::text
        )::text AS "taskId"`,
        [
          identity.runtimeId, identity.keyId, identity.requestId, identity.nonce,
          identity.bodySha256, message.grantId, message.deliveryId,
          message.leaseToken, message.fencingGeneration,
          resultBytes, message.result, resultDigest,
        ],
      ),
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (row?.taskId !== message.result.taskId) throw new Error("Axiom task completion returned an invalid task identity.");
    return privateJson({ completed: true, taskId: row.taskId });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "The Axiom runtime or receive grant is not active." }, { status: 403 });
    if (code === "23505") return privateJson({ error: "The Axiom task completion conflicts with an earlier request." }, { status: 409 });
    if (code === "22023") return privateJson({ error: "The Axiom task result is invalid." }, { status: 400 });
    if (code === "55000") return privateJson({ error: "The Axiom task delivery lease is no longer valid." }, { status: 409 });
    return privateJson({ error: "The Axiom task result could not be stored." }, { status: 503 });
  }
}
