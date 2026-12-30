import { createPublicKey } from "node:crypto";
import {
  axiomRequestBodySha256,
  verifyAxiomRuntimeRequest,
  type SignedAxiomRuntimeRequest,
} from "../../../../../src/axiom/runtime-auth.js";
import { parseAxiomSelfAssessmentRequest } from "../../../../../src/axiom/runtime-protocol.js";
import { withAxiomDatabaseTransaction } from "../../../../../src/db/transaction.js";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "../../../../../src/security/read-bounded-request-text.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ROUTE_PATH = "/api/axiom/v1/send";
const HEADER = {
  runtimeId: "x-axiom-runtime-id",
  keyId: "x-axiom-key-id",
  requestId: "x-axiom-request-id",
  timestamp: "x-axiom-timestamp",
  nonce: "x-axiom-nonce",
  bodySha256: "x-axiom-body-sha256",
  signature: "x-axiom-signature",
} as const;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

function privateJson(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("Cache-Control", "private, no-store");
  headers.set("Pragma", "no-cache");
  return Response.json(body, { ...init, headers });
}

function rejected(): Response {
  return privateJson({ error: "Axiom runtime authentication failed." }, { status: 401 });
}

/** Accepts a signed, grant-bound Axiom message and atomically stores its Nova delivery. */
export async function POST(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (
    request.method !== "POST" ||
    url.pathname !== ROUTE_PATH ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return privateJson({ error: "The request target is invalid." }, { status: 404 });
  }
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

  const values = Object.fromEntries(
    Object.entries(HEADER).map(([key, header]) => [key, request.headers.get(header) ?? ""]),
  );
  if (
    !UUID_PATTERN.test(values.runtimeId) ||
    !KEY_ID_PATTERN.test(values.keyId) ||
    !UUID_PATTERN.test(values.requestId) ||
    !/^\d{10,16}$/.test(values.timestamp) ||
    !NONCE_PATTERN.test(values.nonce) ||
    !SHA256_PATTERN.test(values.bodySha256) ||
    !SIGNATURE_PATTERN.test(values.signature)
  ) {
    return rejected();
  }

  const timestamp = Number(values.timestamp);
  if (!Number.isSafeInteger(timestamp)) return rejected();

  let message;
  try {
    message = parseAxiomSelfAssessmentRequest(body);
  } catch {
    return privateJson({ error: "The Axiom message does not match protocol version 1." }, { status: 400 });
  }

  const signed: SignedAxiomRuntimeRequest = {
    runtimeId: values.runtimeId,
    keyId: values.keyId,
    requestId: values.requestId,
    timestamp,
    nonce: values.nonce,
    method: "POST",
    path: ROUTE_PATH,
    bodySha256: values.bodySha256,
    signature: values.signature,
  };
  if (axiomRequestBodySha256(body) !== values.bodySha256) return rejected();

  try {
    const keyResult = await withAxiomDatabaseTransaction((client) =>
      client.query(
        "SELECT runtime_status AS \"runtimeStatus\", key_status AS \"keyStatus\", public_key_pem AS \"publicKeyPem\" FROM axiom_private.lookup_runtime_key($1::uuid, $2)",
        [values.runtimeId, values.keyId],
      ),
    );
    const key = keyResult.rows[0] as Record<string, unknown> | undefined;
    if (
      !key ||
      key.runtimeStatus !== "active" ||
      key.keyStatus !== "active" ||
      typeof key.publicKeyPem !== "string"
    ) {
      return rejected();
    }

    let publicKey;
    try {
      publicKey = createPublicKey(key.publicKeyPem);
    } catch {
      return rejected();
    }
    if (publicKey.asymmetricKeyType !== "ed25519" ||
        !verifyAxiomRuntimeRequest({ ...signed, body }, { publicKey })) {
      return rejected();
    }

    const result = await withAxiomDatabaseTransaction((client) =>
      client.query(
        `SELECT message_id::text AS "messageId", created, replayed
         FROM axiom_private.send_to_nova(
           $1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::uuid,
           $7::uuid, $8::uuid, $9::bytea, $10::jsonb, $11::text
         )`,
        [
          values.runtimeId,
          values.keyId,
          values.requestId,
          values.nonce,
          values.bodySha256,
          message.grantId,
          message.correlationId,
          message.idempotencyKey,
          body,
          message,
          values.bodySha256,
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
