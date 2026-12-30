import {
  createHash,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyLike,
} from "node:crypto";

const AXIOM_API_PREFIX = "/api/axiom/v1/";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;

export const AXIOM_RUNTIME_REQUEST_MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;
export const AXIOM_RUNTIME_REQUEST_MAX_BODY_BYTES = 32_768;

export interface AxiomRuntimeRequestIdentity {
  runtimeId: string;
  keyId: string;
  requestId: string;
  timestamp: number;
  nonce: string;
}

export interface AxiomRuntimeRequestToSign extends AxiomRuntimeRequestIdentity {
  method: "POST";
  path: string;
  body: Uint8Array;
}

export interface SignedAxiomRuntimeRequest extends AxiomRuntimeRequestIdentity {
  method: "POST";
  path: string;
  bodySha256: string;
  signature: string;
}

export interface AxiomRuntimeRequestVerificationOptions {
  publicKey: KeyLike;
  now?: number;
  maxClockSkewMs?: number;
}

export function axiomRequestBodySha256(body: Uint8Array): string {
  return createHash("sha256").update(body).digest("hex");
}

function validateIdentity(identity: AxiomRuntimeRequestIdentity): void {
  if (!UUID_PATTERN.test(identity.runtimeId)) {
    throw new Error("Axiom runtime identity is invalid.");
  }
  if (!KEY_ID_PATTERN.test(identity.keyId)) {
    throw new Error("Axiom runtime key identifier is invalid.");
  }
  if (!UUID_PATTERN.test(identity.requestId)) {
    throw new Error("Axiom request identifier is invalid.");
  }
  if (!Number.isSafeInteger(identity.timestamp) || identity.timestamp < 0) {
    throw new Error("Axiom request timestamp is invalid.");
  }
  if (!NONCE_PATTERN.test(identity.nonce)) {
    throw new Error("Axiom request nonce is invalid.");
  }
}

function validateRoute(method: string, path: string): asserts method is "POST" {
  if (method !== "POST") {
    throw new Error("Axiom request method is not supported.");
  }
  if (
    typeof path !== "string" ||
    path.length > 256 ||
    !path.startsWith(AXIOM_API_PREFIX) ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("%") ||
    path.includes("\\") ||
    path.includes("//") ||
    path.split("/").some((segment) => segment === "." || segment === "..") ||
    !/^\/api\/axiom\/v1\/(send|poll|ack|renew|status)$/.test(path)
  ) {
    throw new Error("Axiom request path is invalid.");
  }
}

function canonicalPayload(input: {
  runtimeId: string;
  keyId: string;
  requestId: string;
  timestamp: number;
  nonce: string;
  method: string;
  path: string;
  bodySha256: string;
}): Buffer {
  validateIdentity(input);
  validateRoute(input.method, input.path);
  if (!SHA256_PATTERN.test(input.bodySha256)) {
    throw new Error("Axiom request body digest is invalid.");
  }
  return Buffer.from([
    "axiom-runtime-request-v1",
    "engineering-director-axiom-api",
    input.runtimeId,
    input.keyId,
    input.requestId,
    String(input.timestamp),
    input.nonce,
    input.method,
    input.path,
    input.bodySha256,
  ].join("\n"), "utf8");
}

/** Signs a request with the Axiom host's Ed25519 private key. */
export function signAxiomRuntimeRequest(
  input: AxiomRuntimeRequestToSign,
  privateKey: KeyLike,
): SignedAxiomRuntimeRequest {
  if (!(input.body instanceof Uint8Array) || input.body.byteLength > AXIOM_RUNTIME_REQUEST_MAX_BODY_BYTES) {
    throw new Error("Axiom request body exceeds the supported byte limit.");
  }
  const bodySha256 = axiomRequestBodySha256(input.body);
  const canonical = canonicalPayload({ ...input, bodySha256 });
  const signature = cryptoSign(null, canonical, privateKey).toString("base64url");
  return {
    runtimeId: input.runtimeId,
    keyId: input.keyId,
    requestId: input.requestId,
    timestamp: input.timestamp,
    nonce: input.nonce,
    method: input.method,
    path: input.path,
    bodySha256,
    signature,
  };
}

/**
 * Verifies identity syntax, route, exact body digest, Ed25519 signature and
 * clock window. Replay protection is deliberately external: the API must
 * atomically consume request ID and nonce with the mailbox operation.
 * Tenant/workspace are omitted so callers cannot choose their own scope.
 */
export function verifyAxiomRuntimeRequest(
  input: SignedAxiomRuntimeRequest & { body: Uint8Array },
  options: AxiomRuntimeRequestVerificationOptions,
): boolean {
  try {
    if (
      !(input.body instanceof Uint8Array) ||
      input.body.byteLength > AXIOM_RUNTIME_REQUEST_MAX_BODY_BYTES
    ) {
      return false;
    }
    validateIdentity(input);
    validateRoute(input.method, input.path);
    if (
      !SHA256_PATTERN.test(input.bodySha256) ||
      axiomRequestBodySha256(input.body) !== input.bodySha256 ||
      !SIGNATURE_PATTERN.test(input.signature)
    ) {
      return false;
    }
    const now = options.now ?? Date.now();
    const maxClockSkewMs = options.maxClockSkewMs ?? AXIOM_RUNTIME_REQUEST_MAX_CLOCK_SKEW_MS;
    if (
      !Number.isSafeInteger(now) ||
      !Number.isSafeInteger(maxClockSkewMs) ||
      maxClockSkewMs < 1_000 ||
      maxClockSkewMs > 10 * 60 * 1000 ||
      Math.abs(now - input.timestamp) > maxClockSkewMs
    ) {
      return false;
    }
    const canonical = canonicalPayload(input);
    const signature = Buffer.from(input.signature, "base64url");
    if (signature.byteLength !== 64) return false;
    return cryptoVerify(null, canonical, options.publicKey, signature);
  } catch {
    return false;
  }
}
