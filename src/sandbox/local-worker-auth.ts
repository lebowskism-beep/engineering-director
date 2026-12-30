import {
  createHash,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyLike,
} from "node:crypto";

const WORKER_API_PREFIX = "/api/worker/v1/";
const REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORKER_ID_PATTERN = REQUEST_ID_PATTERN;
const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
const NONCE_PATTERN = /^[A-Za-z0-9_-]{22,128}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{86}$/;
export const WORKER_REQUEST_MAX_CLOCK_SKEW_MS = 2 * 60 * 1000;

export interface WorkerRequestIdentity {
  workerId: string;
  keyId: string;
  requestId: string;
  timestamp: number;
  nonce: string;
}

export interface WorkerRequestToSign extends WorkerRequestIdentity {
  method: "GET" | "POST";
  path: string;
  body: Uint8Array;
}

export interface SignedWorkerRequest extends WorkerRequestIdentity {
  method: "GET" | "POST";
  path: string;
  bodySha256: string;
  signature: string;
}

export interface WorkerRequestVerificationOptions {
  publicKey: KeyLike;
  now?: number;
  maxClockSkewMs?: number;
}

export function sha256Hex(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function validateIdentity(identity: WorkerRequestIdentity): void {
  if (!WORKER_ID_PATTERN.test(identity.workerId)) {
    throw new Error("Worker identity is invalid.");
  }
  if (!KEY_ID_PATTERN.test(identity.keyId)) {
    throw new Error("Worker key identifier is invalid.");
  }
  if (!REQUEST_ID_PATTERN.test(identity.requestId)) {
    throw new Error("Worker request identifier is invalid.");
  }
  if (!Number.isSafeInteger(identity.timestamp) || identity.timestamp < 0) {
    throw new Error("Worker request timestamp is invalid.");
  }
  if (!NONCE_PATTERN.test(identity.nonce)) {
    throw new Error("Worker request nonce is invalid.");
  }
}

function validateRoute(method: string, path: string): asserts method is "GET" | "POST" {
  if (method !== "GET" && method !== "POST") {
    throw new Error("Worker request method is not supported.");
  }
  if (
    typeof path !== "string" ||
    path.length > 512 ||
    !path.startsWith(WORKER_API_PREFIX) ||
    path.includes("?") ||
    path.includes("#") ||
    path.includes("%") ||
    path.includes("\\") ||
    path.includes("//") ||
    path.split("/").some((segment) => segment === "." || segment === "..") ||
    !/^\/api\/worker\/v1\/[a-z0-9/_-]+$/.test(path)
  ) {
    throw new Error("Worker request path is invalid.");
  }
}

function canonicalPayload(input: {
  workerId: string;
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
    throw new Error("Worker request body digest is invalid.");
  }
  return Buffer.from([
    "apprentice-worker-request-v1",
    input.workerId,
    input.keyId,
    input.requestId,
    String(input.timestamp),
    input.nonce,
    input.method,
    input.path,
    input.bodySha256,
  ].join("\n"), "utf8");
}

/**
 * Signs a request envelope with the paired worker's Ed25519 private key.
 * The private key must remain on the worker machine and must never be sent
 * to Apprentice.
 */
export function signWorkerRequest(
  input: WorkerRequestToSign,
  privateKey: KeyLike,
): SignedWorkerRequest {
  const bodySha256 = sha256Hex(input.body);
  const canonical = canonicalPayload({ ...input, bodySha256 });
  const signature = cryptoSign(null, canonical, privateKey).toString("base64url");
  return {
    workerId: input.workerId,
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
 * Verifies request identity, route, body digest, signature, and clock window.
 * Replay protection is deliberately not implemented here: the API handler
 * must atomically consume (workerId, nonce) in durable storage before acting.
 */
export function verifyWorkerRequest(
  input: SignedWorkerRequest & { body: Uint8Array },
  options: WorkerRequestVerificationOptions,
): boolean {
  validateIdentity(input);
  validateRoute(input.method, input.path);
  if (!SHA256_PATTERN.test(input.bodySha256) || sha256Hex(input.body) !== input.bodySha256) {
    return false;
  }
  if (!SIGNATURE_PATTERN.test(input.signature)) {
    return false;
  }
  const now = options.now ?? Date.now();
  const maxClockSkewMs = options.maxClockSkewMs ?? WORKER_REQUEST_MAX_CLOCK_SKEW_MS;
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
}
