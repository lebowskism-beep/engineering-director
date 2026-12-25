import { describe, expect, it } from "vitest";
import type { ReceivedEvent } from "eve/events";
import {
  applyInteractionLifecycleEvent,
  createInteractionLifecycle,
} from "./interaction-lifecycle.js";

function event(type: string, data: unknown): ReceivedEvent {
  return {
    type,
    data,
    meta: {
      at: "2026-12-23T00:00:00.000Z",
      position: { line: 1, index: 0 },
    },
  };
}

describe("native interaction response lifecycle", () => {
  it("keeps an applied response locked until the interaction itself settles", () => {
    const lifecycle = createInteractionLifecycle();

    applyInteractionLifecycleEvent(
      event("response.submitted", {
        responseId: "response-1",
        interactionId: "interaction-1",
      }),
      lifecycle,
    );
    expect(lifecycle.awaitingSettlement.has("interaction-1")).toBe(true);

    applyInteractionLifecycleEvent(
      event("response.settled", { responseId: "response-1", outcome: "applied" }),
      lifecycle,
    );
    expect(lifecycle.awaitingSettlement.has("interaction-1")).toBe(true);

    applyInteractionLifecycleEvent(
      event("interaction.settled", { interactionId: "interaction-1", outcome: "accepted" }),
      lifecycle,
    );
    expect(lifecycle.awaitingSettlement.has("interaction-1")).toBe(false);
  });

  it("allows a retry after a response is refused or fails", () => {
    for (const outcome of ["refused", "failed", "withdrawn", "abandoned", "expired"]) {
      const lifecycle = createInteractionLifecycle([
        event("response.submitted", {
          responseId: `response-${outcome}`,
          interactionId: "interaction-1",
        }),
      ]);
      applyInteractionLifecycleEvent(
        event("response.settled", {
          responseId: `response-${outcome}`,
          outcome,
        }),
        lifecycle,
      );
      expect(lifecycle.awaitingSettlement.has("interaction-1")).toBe(false);
    }
  });

  it("tracks multiple interactions independently", () => {
    const lifecycle = createInteractionLifecycle([
      event("response.submitted", {
        responseId: "response-1",
        interactionId: "interaction-1",
      }),
      event("response.submitted", {
        responseId: "response-2",
        interactionId: "interaction-2",
      }),
    ]);

    applyInteractionLifecycleEvent(
      event("interaction.settled", { interactionId: "interaction-1", outcome: "accepted" }),
      lifecycle,
    );

    expect([...lifecycle.awaitingSettlement]).toEqual(["interaction-2"]);
  });

  it("reconstructs an in-flight response after app restart", () => {
    const lifecycle = createInteractionLifecycle([
      event("response.submitted", {
        responseId: "response-1",
        interactionId: "interaction-1",
      }),
      event("response.settled", { responseId: "response-1", outcome: "applied" }),
    ]);

    expect([...lifecycle.awaitingSettlement]).toEqual(["interaction-1"]);
  });

  it("ignores malformed response and settlement payloads", () => {
    const lifecycle = createInteractionLifecycle();
    applyInteractionLifecycleEvent(event("response.submitted", { responseId: 1 }), lifecycle);
    applyInteractionLifecycleEvent(event("response.settled", {}), lifecycle);
    applyInteractionLifecycleEvent(event("interaction.settled", { interactionId: null }), lifecycle);

    expect(lifecycle.responseToInteraction.size).toBe(0);
    expect(lifecycle.awaitingSettlement.size).toBe(0);
  });
});
