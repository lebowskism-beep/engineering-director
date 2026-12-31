import { createPrivateKey, KeyObject, randomBytes, randomUUID, type KeyLike } from "node:crypto";
import { z } from "zod";
import {
  signAxiomRuntimeRequest,
} from "./runtime-auth.js";
import {
  AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION,
  AxiomAckRequestSchema,
  AxiomPollRequestSchema,
  AxiomRenewRequestSchema,
  AxiomSelfAssessmentRequestSchema,
  AxiomSelfAssessmentResponseSchema,
  AXIOM_RUNTIME_MAX_MESSAGE_BYTES,
  type AxiomSelfAssessmentRequest,
} from "./runtime-protocol.js";
import { AxiomTaskCompletionRequestSchema, AxiomTaskRequestSchema, type AxiomTaskRequest, type AxiomTaskResult } from "./task-protocol.js";

const UUID = z.string().uuid();
const LEASE_TOKEN = z.string().length(72).regex(/^[0-9a-f-]{72}$/i);

const SendResultSchema = z.object({
  accepted: z.literal(true),
  messageId: UUID,
  created: z.boolean(),
  replayed: z.boolean(),
}).strict();

const timestampText = z.string().refine((value) => Number.isFinite(Date.parse(value)), "Expected a valid timestamp.");

const DeliveryEnvelope = {
  deliveryId: UUID,
  messageId: UUID,
  grantId: UUID,
  correlationId: UUID,
  leaseToken: LEASE_TOKEN,
  fencingGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  messageExpiresAt: timestampText,
  leaseExpiresAt: timestampText,
};
const DeliverySchema = z.union([
  z.object({
    ...DeliveryEnvelope,
    response: AxiomSelfAssessmentResponseSchema,
    task: z.never().optional(),
  }).strict(),
  z.object({
    ...DeliveryEnvelope,
    task: AxiomTaskRequestSchema,
    response: z.never().optional(),
  }).strict(),
]);

const PollResultSchema = z.object({
  accepted: z.literal(true),
  delivery: DeliverySchema.nullable(),
}).strict();

const RenewResultSchema = z.object({
  renewed: z.literal(true),
  leaseExpiresAt: timestampText,
}).strict();

const AckResultSchema = z.object({
  acknowledged: z.literal(true),
  messageId: UUID,
}).strict();

const TaskCompletionResultSchema = z.object({
  completed: z.literal(true),
  taskId: UUID,
}).strict();

export type AxiomRuntimeDelivery = z.infer<typeof DeliverySchema>;
export type AxiomRuntimeTaskDelivery = AxiomRuntimeDelivery & { task: AxiomTaskRequest };
export type AxiomRuntimeSendResult = z.infer<typeof SendResultSchema>;

export class AxiomRuntimeHttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "AxiomRuntimeHttpError";
  }
}

export class AxiomRuntimeResponseTooLargeError extends Error {
  constructor() {
    super("The Axiom API response exceeded the configured byte limit.");
    this.name = "AxiomRuntimeResponseTooLargeError";
  }
}

export interface AxiomRuntimeClientOptions {
  /** API origin, for example https://engineering.example.com. */
  baseUrl: string;
  runtimeId: string;
  keyId: string;
  /** Private Ed25519 key stays on the runtime host and is never serialized. */
  privateKey: KeyLike;
  fetch?: typeof fetch;
  now?: () => number;
  requestId?: () => string;
  nonce?: () => string;
  maxResponseBytes?: number;
}

export interface AxiomSelfAssessmentRequestInput {
  grantId: string;
  correlationId: string;
  idempotencyKey: string;
  prompt: string;
  runtimeVersion: string;
  reportedCapabilities: string[];
  observedAt?: number;
}

export interface AxiomLeaseInput {
  grantId: string;
  deliveryId: string;
  leaseToken: string;
  fencingGeneration: number;
}

function validateBaseUrl(value: string): URL {
  if (typeof value !== "string" || value.length < 8 || value.length > 2_048) {
    throw new Error("Axiom API base URL is invalid.");
  }
  const url = new URL(value);
  const loopback = url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]" ||
    url.hostname === "::1";
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("Axiom API must use HTTPS, or HTTP on loopback only, without URL credentials or extra path components.");
  }
  return url;
}

async function readBoundedResponse(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength && /^\d+$/.test(declaredLength) && Number(declaredLength) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw new AxiomRuntimeResponseTooLargeError();
  }
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AxiomRuntimeResponseTooLargeError();
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }

  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function parseJsonBytes(bytes: Uint8Array): unknown {
  let source: string;
  try {
    source = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("Axiom API returned invalid UTF-8.");
  }
  try {
    return JSON.parse(source) as unknown;
  } catch {
    throw new Error("Axiom API returned invalid JSON.");
  }
}

/**
 * Minimal signed client for the Axiom mailbox protocol.
 *
 * It deliberately performs no automatic retries. Every HTTP envelope has a
 * one-use request ID and nonce. In particular, if a poll response is lost,
 * the server may already have claimed a delivery and intentionally stores only
 * a hash of the lease token. The runtime must wait for that lease to expire
 * before reclaiming; it cannot safely retry the same poll and recover the
 * original token.
 */
export class AxiomRuntimeClient {
  private readonly baseUrl: URL;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly requestId: () => string;
  private readonly nonce: () => string;
  private readonly maxResponseBytes: number;
  private readonly privateKey: KeyObject;

  constructor(private readonly options: AxiomRuntimeClientOptions) {
    this.baseUrl = validateBaseUrl(options.baseUrl);
    try {
      this.privateKey = options.privateKey instanceof KeyObject
        ? options.privateKey
        : createPrivateKey(options.privateKey);
    } catch {
      throw new Error("Axiom runtime requires a valid Ed25519 private key.");
    }
    if (this.privateKey.type !== "private" || this.privateKey.asymmetricKeyType !== "ed25519") {
      throw new Error("Axiom runtime requires a private Ed25519 key.");
    }
    if (!z.string().uuid().safeParse(options.runtimeId).success) {
      throw new Error("Axiom runtime ID must be a UUID.");
    }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(options.keyId)) {
      throw new Error("Axiom key ID is invalid.");
    }
    this.fetchImpl = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.requestId = options.requestId ?? randomUUID;
    this.nonce = options.nonce ?? (() => randomBytes(32).toString("base64url"));
    this.maxResponseBytes = options.maxResponseBytes ?? 32_768;
    if (!Number.isSafeInteger(this.maxResponseBytes) || this.maxResponseBytes < 1_024 || this.maxResponseBytes > 262_144) {
      throw new Error("Axiom response byte limit must be between 1024 and 262144.");
    }
  }

  async sendSelfAssessmentRequest(
    input: AxiomSelfAssessmentRequestInput,
    signal?: AbortSignal,
  ): Promise<AxiomRuntimeSendResult> {
    const message: AxiomSelfAssessmentRequest = AxiomSelfAssessmentRequestSchema.parse({
      grantId: input.grantId,
      protocolVersion: AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION,
      messageType: "self_assessment_request",
      correlationId: input.correlationId,
      idempotencyKey: input.idempotencyKey,
      prompt: input.prompt,
      runtimeVersion: input.runtimeVersion,
      reportedCapabilities: input.reportedCapabilities,
      observedAt: input.observedAt ?? this.now(),
    });
    const value = await this.post("/api/axiom/v1/send", message, signal);
    return SendResultSchema.parse(value);
  }

  async pollInbox(
    grantId: string,
    leaseSeconds = 60,
    signal?: AbortSignal,
  ): Promise<AxiomRuntimeDelivery | null> {
    const body = AxiomPollRequestSchema.parse({
      grantId,
      protocolVersion: AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION,
      messageType: "poll_request",
      leaseSeconds,
    });
    const value = await this.post("/api/axiom/v1/poll", body, signal);
    const result = PollResultSchema.parse(value);
    return result.delivery;
  }

  async renewLease(
    lease: AxiomLeaseInput,
    leaseSeconds = 60,
    signal?: AbortSignal,
  ): Promise<string> {
    const body = AxiomRenewRequestSchema.parse({
      grantId: lease.grantId,
      protocolVersion: AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION,
      messageType: "lease_renew_request",
      deliveryId: lease.deliveryId,
      leaseToken: lease.leaseToken,
      fencingGeneration: lease.fencingGeneration,
      leaseSeconds,
    });
    const value = await this.post("/api/axiom/v1/renew", body, signal);
    return RenewResultSchema.parse(value).leaseExpiresAt;
  }

  async acknowledge(
    lease: AxiomLeaseInput,
    signal?: AbortSignal,
  ): Promise<string> {
    const body = AxiomAckRequestSchema.parse({
      grantId: lease.grantId,
      protocolVersion: AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION,
      messageType: "ack_request",
      deliveryId: lease.deliveryId,
      leaseToken: lease.leaseToken,
      fencingGeneration: lease.fencingGeneration,
    });
    const value = await this.post("/api/axiom/v1/ack", body, signal);
    return AckResultSchema.parse(value).messageId;
  }

  async completeTask(
    lease: AxiomLeaseInput,
    result: AxiomTaskResult,
    signal?: AbortSignal,
  ): Promise<string> {
    const body = AxiomTaskCompletionRequestSchema.parse({
      grantId: lease.grantId,
      protocolVersion: AXIOM_RUNTIME_MESSAGE_PROTOCOL_VERSION,
      messageType: "task_completion_request",
      deliveryId: lease.deliveryId,
      leaseToken: lease.leaseToken,
      fencingGeneration: lease.fencingGeneration,
      result,
    });
    const value = await this.post("/api/axiom/v1/result", body, signal);
    return TaskCompletionResultSchema.parse(value).taskId;
  }

  private async post(path: string, payload: unknown, signal?: AbortSignal): Promise<unknown> {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    if (body.byteLength > AXIOM_RUNTIME_MAX_MESSAGE_BYTES) {
      throw new Error("Axiom request body exceeds the supported byte limit.");
    }

    const identity = {
      runtimeId: this.options.runtimeId,
      keyId: this.options.keyId,
      requestId: this.requestId(),
      timestamp: this.now(),
      nonce: this.nonce(),
    };
    const signed = signAxiomRuntimeRequest({
      ...identity,
      method: "POST",
      path,
      body,
    }, this.privateKey);

    const response = await this.fetchImpl(new URL(path, this.baseUrl), {
      method: "POST",
      headers: {
        "accept": "application/json",
        "content-type": "application/json",
        "x-axiom-runtime-id": signed.runtimeId,
        "x-axiom-key-id": signed.keyId,
        "x-axiom-request-id": signed.requestId,
        "x-axiom-timestamp": String(signed.timestamp),
        "x-axiom-nonce": signed.nonce,
        "x-axiom-body-sha256": signed.bodySha256,
        "x-axiom-signature": signed.signature,
      },
      body,
      cache: "no-store",
      redirect: "error",
      signal,
    });

    const contentType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType !== "application/json") {
      await response.body?.cancel().catch(() => undefined);
      throw new Error("Axiom API returned an unexpected content type.");
    }
    const responseBytes = await readBoundedResponse(response, this.maxResponseBytes);
    const parsed = parseJsonBytes(responseBytes);
    if (!response.ok) {
      const error = typeof parsed === "object" && parsed !== null && "error" in parsed &&
        typeof (parsed as { error?: unknown }).error === "string"
        ? String((parsed as { error: string }).error).slice(0, 240)
        : "Axiom API request failed.";
      throw new AxiomRuntimeHttpError(response.status, error);
    }
    return parsed;
  }
}
