import { parseAxiomSelfAssessmentRequest } from "../../../../../src/axiom/runtime-protocol.js";
import { authenticateAxiomRuntimeHttpRequest } from "../../../../../src/axiom/runtime-http-auth.js";
import { withAxiomDatabaseTransaction } from "../../../../../src/db/transaction.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE_PATH = "/api/axiom/v1/send";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

/** Accepts a signed, grant-bound Axiom message and atomically stores its Nova delivery. */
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

  const authentication = await authenticateAxiomRuntimeHttpRequest(request, body, ROUTE_PATH);
  if (!authentication.ok) {
    if (authentication.reason === "invalid_target") {
      return privateJson({ error: "The request target is invalid." }, { status: 404 });
    }
    if (authentication.reason === "unavailable") {
      return privateJson({ error: "Axiom authentication is temporarily unavailable." }, { status: 503 });
    }
    return privateJson({ error: "Axiom runtime authentication failed." }, { status: 401 });
  }

  let message;
  try {
    message = parseAxiomSelfAssessmentRequest(body);
  } catch {
    return privateJson({ error: "The Axiom message does not match protocol version 1." }, { status: 400 });
  }

  const identity = authentication.identity;
  try {
    const result = await withAxiomDatabaseTransaction((client) =>
      client.query(
        `SELECT message_id::text AS "messageId", created, replayed
         FROM axiom_private.send_to_nova(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::uuid,
           $7::uuid, $8::uuid, $9::bytea, $10::jsonb, $11::text
         )`,
        [
          identity.runtimeId,
          identity.keyId,
          identity.requestId,
          identity.nonce,
          identity.bodySha256,
          message.grantId,
          message.correlationId,
          message.idempotencyKey,
          body,
          message,
          identity.bodySha256,
        ],
      ),
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (
      !row ||
      typeof row.messageId !== "string" ||
      typeof row.created !== "boolean" ||
      typeof row.replayed !== "boolean"
    ) {
      throw new Error("Axiom mailbox operation returned an invalid result.");
    }
    return privateJson({
      accepted: true,
      messageId: row.messageId,
      created: row.created,
      replayed: row.replayed,
    }, { status: row.created ? 201 : 200 });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
    if (code === "42501") {
      return privateJson({ error: "The Axiom runtime or workspace grant is not active." }, { status: 403 });
    }
    if (code === "23505") {
      return privateJson({ error: "The Axiom request conflicts with a previously accepted request." }, { status: 409 });
    }
    if (code === "22023") {
      return privateJson({ error: "The Axiom message is invalid." }, { status: 400 });
    }
    return privateJson({ error: "The Axiom mailbox is temporarily unavailable." }, { status: 503 });
  }
}
