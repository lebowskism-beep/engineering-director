import { parseAxiomAckRequest } from "../../../../../src/axiom/runtime-protocol.js";
import { authenticateAxiomRuntimeHttpRequest } from "../../../../../src/axiom/runtime-http-auth.js";
import { withAxiomDatabaseTransaction } from "../../../../../src/db/transaction.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE_PATH = "/api/axiom/v1/ack";

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

/** Acknowledges only the exact unexpired lease held by this runtime and grant. */
export async function POST(request: Request): Promise<Response> {
  const contentType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return privateJson({ error: "A JSON request is required." }, { status: 415 });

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
    if (authentication.reason === "invalid_target") return privateJson({ error: "The request target is invalid." }, { status: 404 });
    if (authentication.reason === "unavailable") return privateJson({ error: "Axiom authentication is temporarily unavailable." }, { status: 503 });
    return privateJson({ error: "Axiom runtime authentication failed." }, { status: 401 });
  }

  let message;
  try {
    message = parseAxiomAckRequest(body);
  } catch {
    return privateJson({ error: "The Axiom acknowledgement does not match protocol version 1." }, { status: 400 });
  }

  try {
    const identity = authentication.identity;
    const result = await withAxiomDatabaseTransaction((client) =>
      client.query(
        `SELECT axiom_private.acknowledge_for_axiom(
          $1::uuid, $2::text, $3::uuid, $4::text, $5::text,
          $6::uuid, $7::uuid, $8::text, $9::bigint
        )::text AS "messageId"`,
        [
          identity.runtimeId, identity.keyId, identity.requestId, identity.nonce,
          identity.bodySha256, message.grantId, message.deliveryId,
          message.leaseToken, message.fencingGeneration,
        ],
      ),
    );
    const row = result.rows[0] as Record<string, unknown> | undefined;
    if (!row || typeof row.messageId !== "string") throw new Error("Axiom acknowledgement returned an invalid result.");
    return privateJson({ acknowledged: true, messageId: row.messageId });
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code) : "";
    if (code === "42501") return privateJson({ error: "The Axiom runtime or receive grant is not active." }, { status: 403 });
    if (code === "23505") return privateJson({ error: "The Axiom acknowledgement request was replayed or conflicted." }, { status: 409 });
    if (code === "22023") return privateJson({ error: "The Axiom acknowledgement is invalid." }, { status: 400 });
    if (code === "55000") return privateJson({ error: "The Axiom inbox lease is no longer valid." }, { status: 409 });
    return privateJson({ error: "The Axiom mailbox is temporarily unavailable." }, { status: 503 });
  }
}
