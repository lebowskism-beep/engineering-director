import { createHash } from "node:crypto";
import { parseAxiomPollRequest, parseAxiomSelfAssessmentResponse } from "../../../../../src/axiom/runtime-protocol.js";
import { parseAxiomTaskRequest } from "../../../../../src/axiom/task-protocol.js";
import { authenticateAxiomRuntimeHttpRequest } from "../../../../../src/axiom/runtime-http-auth.js";
import { withAxiomDatabaseTransaction } from "../../../../../src/db/transaction.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE_PATH = "/api/axiom/v1/poll";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LEASE_TOKEN = /^[0-9a-f-]{72}$/i;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

/** Claims at most one correlated Nova reply for the authenticated runtime/grant. */
export async function POST(request: Request): Promise<Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") {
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
    message = parseAxiomPollRequest(body);
  } catch {
    return privateJson({ error: "The Axiom poll request does not match protocol version 1." }, { status: 400 });
  }

  const authentication = await authenticateAxiomRuntimeHttpRequest(request, body, ROUTE_PATH);
  if (!authentication.ok) {
    if (authentication.reason === "invalid_target") return privateJson({ error: "The request target is invalid." }, { status: 404 });
    if (authentication.reason === "unavailable") return privateJson({ error: "Axiom authentication is temporarily unavailable." }, { status: 503 });
    return privateJson({ error: "Axiom runtime authentication failed." }, { status: 401 });
  }

  try {
    const identity = authentication.identity;
    const result = await withAxiomDatabaseTransaction((client) =>
      client.query(
        `SELECT delivery_id::text AS "deliveryId",
                message_id::text AS "messageId",
                lease_token AS "leaseToken",
                fencing_generation::text AS "fencingGeneration",
                grant_id::text AS "grantId",
                correlation_id::text AS "correlationId",
                payload_bytes AS "payloadBytes",
                payload_sha256 AS "payloadSha256",
                expires_at::text AS "messageExpiresAt",
                lease_expires_at::text AS "leaseExpiresAt"
         FROM axiom_private.claim_next_for_axiom(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::uuid, $7::integer
         )`,
        [
          identity.runtimeId, identity.keyId, identity.requestId, identity.nonce,
          identity.bodySha256, message.grantId, message.leaseSeconds,
        ],
      ),
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row) return privateJson({ accepted: true, delivery: null });

    const payloadValue = row.payloadBytes;
    if (!(payloadValue instanceof Uint8Array)) throw new Error("Axiom inbox payload bytes are invalid.");
    const payloadBytes = Buffer.from(payloadValue);
    const payloadSha256 = String(row.payloadSha256 ?? "");
    if (!/^[0-9a-f]{64}$/.test(payloadSha256) ||
        createHash("sha256").update(payloadBytes).digest("hex") !== payloadSha256) {
      throw new Error("Axiom inbox payload digest is invalid.");
    }
    let payload: ReturnType<typeof parseAxiomSelfAssessmentResponse> | ReturnType<typeof parseAxiomTaskRequest>;
    try {
      payload = parseAxiomTaskRequest(payloadBytes);
    } catch {
      payload = parseAxiomSelfAssessmentResponse(payloadBytes);
    }
    const fencingGeneration = Number(row.fencingGeneration);
    const messageExpiresAt = typeof row.messageExpiresAt === "string" ? row.messageExpiresAt : "";
    const leaseExpiresAt = typeof row.leaseExpiresAt === "string" ? row.leaseExpiresAt : "";
    if (
      typeof row.deliveryId !== "string" || !UUID.test(row.deliveryId) ||
      typeof row.messageId !== "string" || !UUID.test(row.messageId) ||
      typeof row.grantId !== "string" || !UUID.test(row.grantId) ||
      typeof row.correlationId !== "string" || !UUID.test(row.correlationId) ||
      typeof row.leaseToken !== "string" || !LEASE_TOKEN.test(row.leaseToken) ||
      !Number.isSafeInteger(fencingGeneration) || fencingGeneration < 1 ||
      !Number.isFinite(Date.parse(messageExpiresAt)) || Date.parse(messageExpiresAt) <= Date.now() ||
      !Number.isFinite(Date.parse(leaseExpiresAt)) || Date.parse(leaseExpiresAt) <= Date.now() ||
      payload.correlationId !== row.correlationId ||
      row.grantId !== message.grantId
    ) {
      throw new Error("Axiom inbox delivery envelope is inconsistent.");
    }

    return privateJson({
      accepted: true,
      delivery: {
        deliveryId: row.deliveryId,
        messageId: row.messageId,
        grantId: row.grantId,
        correlationId: row.correlationId,
        leaseToken: row.leaseToken,
        fencingGeneration,
        messageExpiresAt: row.messageExpiresAt,
        leaseExpiresAt: row.leaseExpiresAt,
        ...(payload.messageType === "task_request" ? { task: payload } : { response: payload }),
      },
    });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "The Axiom runtime or receive grant is not active." }, { status: 403 });
    if (code === "23505") return privateJson({ error: "The Axiom poll request was replayed or conflicted." }, { status: 409 });
    if (code === "22023") return privateJson({ error: "The Axiom poll request is invalid." }, { status: 400 });
    if (code === "55000") return privateJson({ error: "The Axiom inbox delivery is no longer available." }, { status: 409 });
    return privateJson({ error: "The Axiom inbox is temporarily unavailable." }, { status: 503 });
  }
}
