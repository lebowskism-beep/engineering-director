import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionRestoreTimeoutError, withTimeout } from "./session-restore.js";

afterEach(() => {
  vi.useRealTimers();
});

describe("bounded native session restoration", () => {
  it("returns the operation result when it completes before the deadline", async () => {
    await expect(withTimeout(Promise.resolve("access-token"), 100, "timed out"))
      .resolves.toBe("access-token");
  });

  it("rejects with a typed timeout without treating the underlying operation as cancelled", async () => {
    vi.useFakeTimers();
    let resolveOperation!: (value: string) => void;
    const operation = new Promise<string>((resolve) => { resolveOperation = resolve; });
    const pending = withTimeout(operation, 50, "restore timed out");
    const assertion = expect(pending).rejects.toBeInstanceOf(SessionRestoreTimeoutError);

    await vi.advanceTimersByTimeAsync(50);
    await assertion;
    resolveOperation("late-token");
    await Promise.resolve();
  });

  it("clears the deadline after a successful operation", async () => {
    vi.useFakeTimers();
    await expect(withTimeout(Promise.resolve("ok"), 50, "timed out")).resolves.toBe("ok");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("rejects invalid timeout values", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 0, "timed out"))
      .rejects.toThrow("timeoutMs must be a positive finite number.");
  });
});
