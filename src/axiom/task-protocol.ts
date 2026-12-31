import { z } from "zod";
import { parseAxiomMessageBytes } from "./runtime-protocol.js";

const uuid = z.string().uuid();
const boundedText = (max: number) => z.string().min(1).max(max).refine((value) => !value.includes("\u0000"), "Text must not contain NUL characters.");

/**
 * A task authored by Nova and delivered to one paired Axiom runtime.
 * Authorization and runtime selection are enforced by the mailbox service;
 * these fields are correlation data, not authority claims.
 */
export const AxiomTaskRequestSchema = z.object({
  grantId: uuid,
  protocolVersion: z.literal(1),
  messageType: z.literal("task_request"),
  taskId: uuid,
  correlationId: uuid,
  idempotencyKey: uuid,
  prompt: boundedText(6_000),
  issuedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
}).strict().refine((value) => value.expiresAt > value.issuedAt, {
  message: "Task expiry must be later than its issue time.",
  path: ["expiresAt"],
});

export type AxiomTaskRequest = z.infer<typeof AxiomTaskRequestSchema>;

export function parseAxiomTaskRequest(raw: Uint8Array): AxiomTaskRequest {
  return AxiomTaskRequestSchema.parse(parseAxiomMessageBytes(raw));
}

/**
 * Result produced by the local runtime. A failed task must carry an error;
 * a successful task must carry output. Both remain bounded for mailbox safety.
 */
export const AxiomTaskResultSchema = z.object({
  protocolVersion: z.literal(1),
  messageType: z.literal("task_result"),
  taskId: uuid,
  correlationId: uuid,
  status: z.enum(["succeeded", "failed"]),
  output: z.string().max(10_000)
    .refine((value) => !/[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F]/.test(value), "Output contains unsupported control characters.")
    .refine((value) => new TextEncoder().encode(value).byteLength <= 7_000, "Output exceeds the UTF-8 byte limit.")
    .optional(),
  error: boundedText(1_000).optional(),
  runtimeVersion: boundedText(80),
  model: boundedText(120),
  completedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
}).strict().superRefine((value, context) => {
  if (value.status === "succeeded" && !value.output) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["output"],
      message: "Successful tasks require output.",
    });
  }
  if (value.status === "failed" && !value.error) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["error"],
      message: "Failed tasks require an error.",
    });
  }
});

export type AxiomTaskResult = z.infer<typeof AxiomTaskResultSchema>;

export const AxiomTaskCompletionRequestSchema = z.object({
  grantId: uuid,
  protocolVersion: z.literal(1),
  messageType: z.literal("task_completion_request"),
  deliveryId: uuid,
  leaseToken: z.string().length(72).regex(/^[0-9a-f-]{72}$/i),
  fencingGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  result: AxiomTaskResultSchema,
}).strict().superRefine((value, context) => {
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > 16_384) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["result"], message: "Task completion envelope exceeds the mailbox byte limit." });
  }
});

export type AxiomTaskCompletionRequest = z.infer<typeof AxiomTaskCompletionRequestSchema>;

export function parseAxiomTaskCompletionRequest(raw: Uint8Array): AxiomTaskCompletionRequest {
  return AxiomTaskCompletionRequestSchema.parse(parseAxiomMessageBytes(raw));
}
