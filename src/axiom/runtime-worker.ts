import { AxiomRuntimeClient, type AxiomRuntimeTaskDelivery } from "./runtime-client.js";
import { LocalTaskExecutor } from "./local-task-executor.js";
import type { AxiomTaskResult } from "./task-protocol.js";

export type AxiomRuntimeWorkerResult =
  | { kind: "idle" }
  | { kind: "task_completed"; taskId: string; status: "succeeded" | "failed" }
  | { kind: "self_assessment_acknowledged"; messageId: string };

export interface AxiomRuntimeWorkerOptions {
  client: AxiomRuntimeClient;
  executor: LocalTaskExecutor;
  grantId: string;
  runtimeVersion: string;
  model: string;
  leaseSeconds?: number;
  now?: () => number;
}

/**
 * One bounded mailbox iteration. Task execution is local and text-only;
 * completion is separately signed and fenced by the original delivery lease.
 */
export class AxiomRuntimeWorker {
  private readonly now: () => number;

  constructor(private readonly options: AxiomRuntimeWorkerOptions) {
    this.now = options.now ?? Date.now;
    const leaseSeconds = options.leaseSeconds ?? 300;
    if (!Number.isInteger(leaseSeconds) || leaseSeconds < 10 || leaseSeconds > 300) {
      throw new RangeError("Axiom worker lease must be between 10 and 300 seconds.");
    }
    if (!options.runtimeVersion || options.runtimeVersion.length > 80 ||
        !options.model || options.model.length > 120) {
      throw new Error("Axiom worker runtime version and model are required.");
    }
  }

  async runOnce(signal?: AbortSignal): Promise<AxiomRuntimeWorkerResult> {
    const delivery = await this.options.client.pollInbox(
      this.options.grantId,
      this.options.leaseSeconds ?? 300,
      signal,
    );
    if (!delivery) return { kind: "idle" };

    if ("task" in delivery) {
      const result = await this.executeTask(delivery, signal);
      const taskId = await this.options.client.completeTask({
        grantId: delivery.grantId,
        deliveryId: delivery.deliveryId,
        leaseToken: delivery.leaseToken,
        fencingGeneration: delivery.fencingGeneration,
      }, result, signal);
      return { kind: "task_completed", taskId, status: result.status };
    }

    const messageId = await this.options.client.acknowledge({
      grantId: delivery.grantId,
      deliveryId: delivery.deliveryId,
      leaseToken: delivery.leaseToken,
      fencingGeneration: delivery.fencingGeneration,
    }, signal);
    return { kind: "self_assessment_acknowledged", messageId };
  }

  private async executeTask(
    delivery: AxiomRuntimeTaskDelivery,
    signal?: AbortSignal,
  ): Promise<AxiomTaskResult> {
    try {
      return await this.options.executor.execute(delivery.task, signal);
    } catch (error) {
      const message = (error instanceof Error ? error.message : "Local task execution failed.").replaceAll("\\u0000", "");
      return {
        protocolVersion: 1,
        messageType: "task_result",
        taskId: delivery.task.taskId,
        correlationId: delivery.task.correlationId,
        status: "failed",
        error: message.slice(0, 1_000) || "Local task execution failed.",
        runtimeVersion: this.options.runtimeVersion,
        model: this.options.model,
        completedAt: this.now(),
      };
    }
  }
}
