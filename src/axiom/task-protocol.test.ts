import { describe, expect, it } from "vitest";
import {
  AxiomTaskRequestSchema,
  AxiomTaskResultSchema,
  AxiomTaskCompletionRequestSchema,
  parseAxiomTaskRequest,
} from "./task-protocol.js";

const request = {
  grantId: "30000000-0000-4000-8000-000000000003",
  protocolVersion: 1,
  messageType: "task_request",
  taskId: "10000000-0000-4000-8000-000000000001",
  correlationId: "20000000-0000-4000-8000-000000000002",
  idempotencyKey: "40000000-0000-4000-8000-000000000004",
  prompt: "Inspect the current runtime and report its operational status.",
  issuedAt: 1_800_000_000_000,
  expiresAt: 1_800_000_300_000,
} as const;

describe("Axiom Nova task protocol", () => {
  it("accepts a valid bounded Nova task", () => {
    expect(AxiomTaskRequestSchema.parse(request)).toEqual(request);
  });

  it("rejects duplicate JSON keys before validating a task", () => {
    const duplicate = Buffer.from(
      '{"grantId":"30000000-0000-4000-8000-000000000003",' +
      '"protocolVersion":1,"messageType":"task_request",' +
      '"taskId":"10000000-0000-4000-8000-000000000001",' +
      '"correlationId":"20000000-0000-4000-8000-000000000002",' +
      '"idempotencyKey":"40000000-0000-4000-8000-000000000004",' +
      '"prompt":"first","pro\\u006dpt":"second",' +
      '"issuedAt":1800000000000,"expiresAt":1800000300000}',
      "utf8",
    );
    expect(() => parseAxiomTaskRequest(duplicate)).toThrow(/duplicate object keys/);
  });

  it("rejects malformed identity, unknown fields, and expired tasks", () => {
    expect(() => AxiomTaskRequestSchema.parse({ ...request, taskId: "not-a-uuid" })).toThrow();
    expect(() => AxiomTaskRequestSchema.parse({ ...request, privileged: true })).toThrow();
    expect(() => AxiomTaskRequestSchema.parse({ ...request, expiresAt: request.issuedAt })).toThrow();
  });

  it("accepts a successful local runtime result", () => {
    expect(AxiomTaskResultSchema.parse({
      protocolVersion: 1,
      messageType: "task_result",
      taskId: request.taskId,
      correlationId: request.correlationId,
      status: "succeeded",
      output: "Runtime is paired and ready.",
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
      completedAt: 1_800_000_001_000,
    })).toMatchObject({ status: "succeeded", taskId: request.taskId });
  });

  it("requires an error for failed results and output for successful results", () => {
    const base = {
      protocolVersion: 1,
      messageType: "task_result",
      taskId: request.taskId,
      correlationId: request.correlationId,
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
      completedAt: 1_800_000_001_000,
    };
    expect(() => AxiomTaskResultSchema.parse({ ...base, status: "succeeded" })).toThrow();
    expect(() => AxiomTaskResultSchema.parse({ ...base, status: "failed" })).toThrow();
    expect(AxiomTaskResultSchema.parse({
      ...base, status: "failed", error: "Local model endpoint unavailable.",
    })).toMatchObject({ status: "failed" });
  });

  it("validates the fenced task completion envelope and rejects NUL text", () => {
    const result = {
      protocolVersion: 1,
      messageType: "task_result",
      taskId: request.taskId,
      correlationId: request.correlationId,
      status: "succeeded",
      output: "Completed locally.",
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
      completedAt: 1_800_000_001_000,
    };
    expect(AxiomTaskCompletionRequestSchema.parse({
      grantId: request.grantId,
      protocolVersion: 1,
      messageType: "task_completion_request",
      deliveryId: "50000000-0000-4000-8000-000000000005",
      leaseToken: "a".repeat(72),
      fencingGeneration: 1,
      result,
    })).toMatchObject({ messageType: "task_completion_request", result: { taskId: request.taskId } });
    expect(() => AxiomTaskResultSchema.parse({ ...result, output: "漢".repeat(2_500) })).toThrow(/UTF-8 byte limit/);
    expect(() => AxiomTaskRequestSchema.parse({ ...request, prompt: "bad\u0000prompt" })).toThrow();
    expect(() => AxiomTaskResultSchema.parse({ ...result, output: "bad\u0000output" })).toThrow();
  });

  it("bounds task prompts, result output, and model identifiers", () => {
    expect(() => AxiomTaskRequestSchema.parse({ ...request, prompt: "x".repeat(6_001) })).toThrow();
    expect(() => AxiomTaskResultSchema.parse({
      protocolVersion: 1,
      messageType: "task_result",
      taskId: request.taskId,
      correlationId: request.correlationId,
      status: "succeeded",
      output: "x".repeat(10_001),
      runtimeVersion: "0.1.0",
      model: "qwen35-9b-8k:latest",
      completedAt: 1_800_000_001_000,
    })).toThrow();
  });
});
