import { createPublicKey } from "node:crypto";
import {
  verifyAxiomRuntimeRequest,
  type SignedAxiomRuntimeRequest,
} from "./runtime-auth.js";
import { withAxiomDatabaseTransaction } from "../db/transaction.js";

const HEADER = {
  runtimeId: "x-axiom-runtime-id",
  keyId: "x-axiom-key-id",
  requestId: "x-axiom-request-id",
  timestamp: "x-axiom-timestamp",
  nonce: "x-axiom-nonce",
  bodySha256: "x-axiom-body-sha256",
  signature: "x-axiom-signature",
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE = /^[A-Za-z0-9_-]{22,128}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const SIGNATURE = /^[A-Za-z0-9_-]{86}$/;

export interface AuthenticatedAxiomRuntimeIdentity {
  runtimeId: string;
  keyId: string;
  requestId: string;
  timestamp: number;
  nonce: string;
  bodySha256: string;
}

export type AxiomRuntimeHttpAuthentication =
  | { ok: true; identity: AuthenticatedAxiomRuntimeIdentity }
  | { ok: false; reason: "invalid_target" | "unauthorized" | "unavailable" };

/**
 * Verifies the exact raw request body and canonical route before any mailbox
 * operation. The caller must still atomically consume the nonce/request ID
 * inside the operation's transaction.
 */
export async function authenticateAxiomRuntimeHttpRequest(
  request: Request,
  body: Uint8Array,
  routePath: string,
): Promise<AxiomRuntimeHttpAuthentication> {
  const url = new URL(request.url);
  if (
    request.method !== "POST" ||
    url.pathname !== routePath ||
    url.search !== "" ||
    url.hash !== "" ||
    !/^\/api\/axiom\/v1\/(send|poll|ack|renew|result|status)$/.test(routePath)
  ) {
    return { ok: false, reason: "invalid_target" };
  }

  const values = Object.fromEntries(
    Object.entries(HEADER).map(([key, header]) => [key, request.headers.get(header) ?? ""]),
  );
  if (
    !UUID.test(values.runtimeId) ||
    !KEY_ID.test(values.keyId) ||
    !UUID.test(values.requestId) ||
    !/^\d{10,16}$/.test(values.timestamp) ||
    !NONCE.test(values.nonce) ||
    !SHA256.test(values.bodySha256) ||
    !SIGNATURE.test(values.signature) ||
    !(body instanceof Uint8Array)
  ) {
    return { ok: false, reason: "unauthorized" };
  }

  const timestamp = Number(values.timestamp);
  if (!Number.isSafeInteger(timestamp)) {
    return { ok: false, reason: "unauthorized" };
  }

  const signed: SignedAxiomRuntimeRequest = {
    runtimeId: values.runtimeId,
    keyId: values.keyId,
    requestId: values.requestId,
    timestamp,
    nonce: values.nonce,
    method: "POST",
    path: routePath,
    bodySha256: values.bodySha256,
    signature: values.signature,
  };

  try {
    const keyResult = await withAxiomDatabaseTransaction((client) =>
      client.query(
        `SELECT runtime_status AS "runtimeStatus",
                key_status AS "keyStatus",
                public_key_pem AS "publicKeyPem"
         FROM axiom_private.lookup_runtime_key($1::uuid, $2)`,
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
      return { ok: false, reason: "unauthorized" };
    }

    const publicKey = createPublicKey(key.publicKeyPem);
    if (
      publicKey.asymmetricKeyType !== "ed25519" ||
      !verifyAxiomRuntimeRequest({ ...signed, body }, { publicKey })
    ) {
      return { ok: false, reason: "unauthorized" };
    }

    return {
      ok: true,
      identity: {
        runtimeId: values.runtimeId,
        keyId: values.keyId,
        requestId: values.requestId,
        timestamp,
        nonce: values.nonce,
        bodySha256: values.bodySha256,
      },
    };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
