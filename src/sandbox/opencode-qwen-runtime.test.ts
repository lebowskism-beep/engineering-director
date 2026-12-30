import { describe, expect, it, vi } from "vitest";
import {
  createOpenCodeQwenConfig,
  OpenCodeQwenRuntimeError,
  parseOpenCodeQwenUsage,
  runOpenCodeQwenTask,
} from "./opencode-qwen-runtime.js";

const task = {
  repository: "acme/engineering-app",
  sourceCommit: "a".repeat(40),
  workspaceRevision: 4,
  files: [{ path: "README.md", content: "# Engineering App\n" }],
  prompt: "Inspect the project and improve the README with a concise architecture summary.",
};

describe("retired hosted OpenCode/Qwen runtime", () => {
  it("refuses execution even when legacy provider and spend flags are present", async () => {
    const createSandbox = vi.fn();
    await expect(runOpenCodeQwenTask(task, {
      environment: {
        VERCEL: "1",
        ED_OPENCODE_QWEN_ENABLED: "true",
        ED_OPEN_WEIGHT_MODEL_ENABLED: "true",
        ED_OPEN_WEIGHT_OPENROUTER_API_KEY: "legacy-test-key",
        ED_OPENCODE_QWEN_PROVIDER_SPEND_CAP_CONFIRMED: "true",
      },
      createSandbox,
    })).rejects.toBeInstanceOf(OpenCodeQwenRuntimeError);
    expect(createSandbox).not.toHaveBeenCalled();
  });

  it("does not produce a hosted provider configuration or accept provider usage as completion evidence", () => {
    expect(() => createOpenCodeQwenConfig()).toThrow(OpenCodeQwenRuntimeError);
    expect(() => parseOpenCodeQwenUsage('{"type":"step_finish"}')).toThrow(OpenCodeQwenRuntimeError);
  });
});
