import { describe, expect, it } from "vitest";
import {
  readBoundedRequestText,
  RequestBodyTooLargeError,
} from "./read-bounded-request-text.js";

function streamedRequest(
  chunks: Uint8Array[],
  onCancel?: () => void,
): Request {
  let index = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]!);
      } else {
        controller.close();
      }
    },
    cancel() {
      onCancel?.();
    },
  });
  return new Request("https://example.test/resource", {
    method: "POST",
    body,
    // Node's Fetch implementation requires duplex for a streaming request body.
    duplex: "half",
  } as RequestInit);
}

describe("readBoundedRequestText", () => {
  it("reads a body whose UTF-8 byte length is exactly at the limit", async () => {
    const request = streamedRequest([
      new TextEncoder().encode("{\"name\":"),
      new TextEncoder().encode("\"ok\"}"),
    ]);

    await expect(readBoundedRequestText(request, 13)).resolves.toBe("{\"name\":\"ok\"}");
  });

  it("cancels a streamed body as soon as the byte limit is exceeded", async () => {
    let cancelled = false;
    const request = streamedRequest([
      new TextEncoder().encode("1234"),
      new TextEncoder().encode("5678"),
      new TextEncoder().encode("ignored"),
    ], () => { cancelled = true; });

    await expect(readBoundedRequestText(request, 7)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError,
    );
    expect(cancelled).toBe(true);
  });

  it("counts UTF-8 bytes rather than JavaScript characters", async () => {
    const request = streamedRequest([new TextEncoder().encode("éé")]);

    await expect(readBoundedRequestText(request, 3)).rejects.toBeInstanceOf(
      RequestBodyTooLargeError,
    );
    const secondRequest = streamedRequest([new TextEncoder().encode("éé")]);
    await expect(readBoundedRequestText(secondRequest, 4)).resolves.toBe("éé");
  });

  it("rejects invalid UTF-8 rather than silently replacing bytes", async () => {
    const request = streamedRequest([new Uint8Array([0xc3, 0x28])]);
    await expect(readBoundedRequestText(request, 8)).rejects.toThrow();
  });

  it("returns an empty string for a request without a body", async () => {
    const request = new Request("https://example.test/resource");
    await expect(readBoundedRequestText(request, 8)).resolves.toBe("");
  });

  it("rejects invalid byte limits", async () => {
    const request = streamedRequest([]);
    await expect(readBoundedRequestText(request, -1)).rejects.toThrow(RangeError);
  });
});
