import { randomBytes, randomUUID, type KeyLike } from "node:crypto";
import { signAxiomRuntimeRequest } from "./runtime-auth.js";
import {
  AXIOM_RUNTIME_MAX_MESSAGE_BYTES,
  parseAxiomAckRequest,
  parseAxiomPollRequest,
  parseAxiomRenewRequest,
  parseAxiomSelfAssessmentRequest,
  parseAxiomSelfAssessmentResponse,
  type AxiomPollRequest,
  type AxiomAckRequest,
  type AxiomRenewRequest,
  type AxiomSelfAssessmentRequest,
  type AxiomSelfAssessmentResponse,
} from "./runtime-protocol.js";

const API_PATHS = {
  send: "/api/axiom/v1/send",
  poll: "/api/axiom/v1/poll",
  renew: "/api/axiom/v1/renew",
  ack: "/api/axiom/v1/ack",
} as const;

const RESPONSE_LIMIT_BYTES = 32_768;

export interface AxiomRuntimeClientConfig {
  baseUrl: string;
  runtimeId: string;
  keyId: string;
  privateKey: KeyLike;
  fetchImpl?: typeof fetch;
  now?: () => number;
  randomBytes?: (size: number) => Uint8Array;
  randomUUID?: () => string;
}

export interface AxiomAcceptedMessage {
  accepted: true;
  messageId: string;
  created: boolean;
  replayed: boolean;
}

export interface AxiomInboxDelivery {
  deliveryId: string;
  messageId: string;
  grantId: string;
  correlationId: string;
  leaseToken: string;
  fencingGeneration: number;
  messageExpiresAt: string;
  leaseExpiresAt: string;
  response: AxiomSelfAssessmentResponse;
}

export class AxiomRuntimeHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AxiomRuntimeHttpError";
  }
}

function validateBaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Axiom API base URL must be an absolute URL.");
  }
  if (url.username || url.password || url.search || url.hash ||
      (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("Axiom API base URL must contain only an origin, without credentials, path, query or fragment.");
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("Axiom API requires HTTPS; HTTP is allowed only for loopback development.");
  }
  return url;
}

function validateRuntimeId(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("Axiom runtime ID is invalid.");
  }
}

function validateKeyId(value: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) throw new Error("Axiom key ID is invalid.");
}

async function readBoundedResponse(response: Response): Promise<Uint8Array> {
  const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") throw new Error("Axiom API returned an unexpected content type.");
  if (!response.body) throw new Error("Axiom API returned an empty response stream.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > RESPONSE_LIMIT_BYTES) {
        await reader.cancel();
        throw new Error("Axiom API response exceeds the supported size.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function parseResponseBytes(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Axiom API returned invalid UTF-8.");
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error("Axiom API returned invalid JSON.");
  }
}

function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Axiom API response has an invalid shape.");
  }
  return value as Record<string, unknown>;
}

function requireString(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`Axiom API response is missing ${key}.`);
  return value;
}

function requireUuid(value: string, field: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error(`Axiom API response has an invalid ${field}.`);
  }
}

export class AxiomRuntimeClient {
  private readonly origin: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly randomBytes: (size: number) => Uint8Array;
  private readonly randomUUID: () => string;

  constructor(private readonly config: AxiomRuntimeClientConfig) {
    this.origin = validateBaseUrl(config.baseUrl);
    validateRuntimeId(config.runtimeId);
    validateKeyId(config.keyId);
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.now = config.now ?? Date.now;
    this.randomBytes = config.randomBytes ?? ((size) => randomBytes(size));
    this.randomUUID = config.randomUUID ?? randomUUID;
  }

  async send(request: AxiomSelfAssessmentRequest): Promise<AxiomAcceptedMessage> {
    const body = Buffer.from(JSON.stringify(request), "utf8");
    parseAxiomSelfAssessmentRequest(body);
    const value = record(await this.post(API_PATHS.send, body));
    if (value.accepted !== true || typeof value.created !== "boolean" ||
        typeof value.replayed !== "boolean") {
      throw new Error("Axiom send response does not match protocol version 1.");
    }
    const messageId = requireString(value, "messageId");
    requireUuid(messageId, "messageId");
    return { accepted: true, messageId, created: value.created, replayed: value.replayed };
  }

  async poll(input: AxiomPollRequest): Promise<AxiomInboxDelivery | null> {
    const body = Buffer.from(JSON.stringify(input), "utf8");
    parseAxiomPollRequest(body);
    const value = record(await this.post(API_PATHS.poll, body));
    if (value.accepted !== true) throw new Error("Axiom poll response does not match protocol version 1.");
    if (value.delivery === null) return null;
    const delivery = record(value.delivery);
    const deliveryId = requireString(delivery, "deliveryId");
    const messageId = requireString(delivery, "messageId");
    const grantId = requireString(delivery, "grantId");
    const correlationId = requireString(delivery, "correlationId");
    const leaseToken = requireString(delivery, "leaseToken");
    requireUuid(deliveryId, "deliveryId");
    requireUuid(messageId, "messageId");
    requireUuid(grantId, "grantId");
    requireUuid(correlationId, "correlationId");
    if (!/^[0-9a-f-]{72}$/i.test(leaseToken)) throw new Error("Axiom poll response has an invalid lease token.");
    const fencingGeneration = delivery.fencingGeneration;
    if (!Number.isSafeInteger(fencingGeneration) || Number(fencingGeneration) < 1) {
      throw new Error("Axiom poll response has an invalid fencing generation.");
    }
    const messageExpiresAt = requireString(delivery, "messageExpiresAt");
    const leaseExpiresAt = requireString(delivery, "leaseExpiresAt");
    if (!Number.isFinite(Date.parse(messageExpiresAt)) || !Number.isFinite(Date.parse(leaseExpiresAt))) {
      throw new Error("Axiom poll response has invalid expiry timestamps.");
    }
    const response = parseAxiomSelfAssessmentResponse(Buffer.from(JSON.stringify(delivery.response), "utf8"));
    if (response.correlationId !== correlationId) throw new Error("Axiom poll response correlation does not match its delivery.");
    return {
      deliveryId, messageId, grantId, correlationId, leaseToken,
      fencingGeneration: Number(fencingGeneration), messageExpiresAt, leaseExpiresAt, response,
    };
  }

  async renew(input: AxiomRenewRequest): Promise<string> {
    const body = Buffer.from(JSON.stringify(input), "utf8");
    parseAxiomRenewRequest(body);
    const value = record(await this.post(API_PATHS.renew, body));
    if (value.renewed !== true) throw new Error("Axiom renewal response does not match protocol version 1.");
    const expiresAt = requireString(value, "leaseExpiresAt");
    if (!Number.isFinite(Date.parse(expiresAt))) throw new Error("Axiom renewal returned an invalid expiry.");
    return expiresAt;
  }

  async acknowledge(input: AxiomAckRequest): Promise<string> {
    const body = Buffer.from(JSON.stringify(input), "utf8");
    parseAxiomAckRequest(body);
    const value = record(await this.post(API_PATHS.ack, body));
    if (value.acknowledged !== true) throw new Error("Axiom acknowledgement response does not match protocol version 1.");
    const messageId = requireString(value, "messageId");
    requireUuid(messageId, "messageId");
    return messageId;
  }

  private async post(path: string, body: Uint8Array): Promise<unknown> {
    if (body.byteLength > AXIOM_RUNTIME_MAX_MESSAGE_BYTES) {
      throw new Error("Axiom request exceeds the supported message size.");
    }
    const timestamp = this.now();
    const nonce = Buffer.from(this.randomBytes(24)).toString("base64url");
    const requestId = this.randomUUID();
    const envelope = signAxiomRuntimeRequest({
      runtimeId: this.config.runtimeId,
      keyId: this.config.keyId,
      requestId,
      timestamp,
      nonce,
      method: "POST",
      path,
      body,
    }, this.config.privateKey);
    const url = new URL(path, this.origin);
    const response = await this.fetchImpl(url, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        "content-type": "application/json",
        "accept": "application/json",
        "x-axiom-runtime-id": envelope.runtimeId,
        "x-axiom-key-id": envelope.keyId,
        "x-axiom-request-id": envelope.requestId,
        "x-axiom-timestamp": String(envelope.timestamp),
        "x-axiom-nonce": envelope.nonce,
        "x-axiom-body-sha256": envelope.bodySha256,
        "x-axiom-signature": envelope.signature,
      },
      body: Buffer.from(body),
      signal: AbortSignal.timeout(15_000),
    });
    const responseBytes = await readBoundedResponse(response);
    const value = parseResponseBytes(responseBytes);
    if (!response.ok) {
      const message = record(value);
      throw new AxiomRuntimeHttpError(response.status,
        typeof message.error === "string" ? message.error.slice(0, 300) : "Axiom API request failed.");
    }
    return value;
  }
}
