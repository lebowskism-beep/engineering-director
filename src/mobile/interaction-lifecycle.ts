import type { ReceivedEvent } from "eve/events";

export interface InteractionLifecycle {
  readonly responseToInteraction: Map<string, string>;
  readonly awaitingSettlement: Set<string>;
}

/**
 * Reconstructs submitted-but-unsettled interaction responses from durable session history.
 * An applied response remains locked until interaction.settled is observed.
 */
export function createInteractionLifecycle(
  events: readonly ReceivedEvent[] = [],
): InteractionLifecycle {
  const lifecycle: InteractionLifecycle = {
    responseToInteraction: new Map(),
    awaitingSettlement: new Set(),
  };
  for (const event of events) applyInteractionLifecycleEvent(event, lifecycle);
  return lifecycle;
}

export function applyInteractionLifecycleEvent(
  event: ReceivedEvent,
  lifecycle: InteractionLifecycle,
): void {
  const data = typeof event.data === "object" && event.data !== null
    ? event.data as Record<string, unknown>
    : {};

  if (event.type === "response.submitted") {
    if (typeof data.responseId === "string" && typeof data.interactionId === "string") {
      lifecycle.responseToInteraction.set(data.responseId, data.interactionId);
      lifecycle.awaitingSettlement.add(data.interactionId);
    }
    return;
  }

  if (event.type === "response.settled") {
    if (typeof data.responseId !== "string") return;
    const interactionId = lifecycle.responseToInteraction.get(data.responseId);
    lifecycle.responseToInteraction.delete(data.responseId);
    if (interactionId && data.outcome !== "applied") {
      lifecycle.awaitingSettlement.delete(interactionId);
    }
    return;
  }

  if (event.type === "interaction.settled" && typeof data.interactionId === "string") {
    lifecycle.awaitingSettlement.delete(data.interactionId);
  }
}
