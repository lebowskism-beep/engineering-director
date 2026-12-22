import { defineTool } from "eve/tools";
import { z } from "zod";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";

const COMMAND_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16_000;

async function readBounded(stream: ReadableStream<Uint8Array>): Promise<{ text: string; truncated: boolean }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytesKept = 0;
  let truncated = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (bytesKept < MAX_OUTPUT_BYTES) {
        const remaining = MAX_OUTPUT_BYTES - bytesKept;
        const chunk = value.subarray(0, remaining);
        text += decoder.decode(chunk, { stream: true });
        bytesKept += chunk.byteLength;
        if (chunk.byteLength < value.byteLength) truncated = true;
      } else {
        truncated = true;
      }
    }
    text += decoder.decode();
  } finally {
    reader.releaseLock();
  }

  return { text: truncated ? text + "\n[output truncated]" : text, truncated };
}

export default defineTool({
  description: "Run the Node.js built-in test runner in the isolated hosted workspace. Executes discovered test files, but never runs package.json scripts or installs dependencies. Requires a hosted Vercel sandbox and already available dependencies. Network access remains disabled. This is a real code-execution operation with a 30-second limit.",
  inputSchema: z.object({
    repository: z.string().min(1).max(300),
  }),
  async execute({ repository }, ctx) {
    if (process.env.VERCEL !== "1") {
      throw new Error("Project test execution is available only in the hosted Vercel Sandbox. The local just-bash fallback is not a Node.js runtime.");
    }

    const target = parseRepositoryTarget(repository);
    const workingDirectory = `projects/${target.owner}/${target.repository}`;
    const timeoutSignal = AbortSignal.timeout(COMMAND_TIMEOUT_MS);
    const abortSignal = ctx.abortSignal
      ? AbortSignal.any([ctx.abortSignal, timeoutSignal])
      : timeoutSignal;
    const sandbox = await ctx.getSandbox();

    try {
      const child = await sandbox.spawn({
        command: "node --test --test-reporter=dot",
        workingDirectory: sandbox.resolvePath(workingDirectory),
        signal: abortSignal,
      });
      const [stdout, stderr, exit] = await Promise.all([
        readBounded(child.stdout),
        readBounded(child.stderr),
        child.wait(),
      ]);
      const timedOut = timeoutSignal.aborted && !ctx.abortSignal?.aborted;

      return {
        repository: target.canonical,
        command: "node --test --test-reporter=dot",
        status: exit.exitCode === 0 ? "passed" : "failed",
        exitCode: exit.exitCode,
        timedOut,
        stdout: stdout.text,
        stderr: stderr.text,
        outputTruncated: stdout.truncated || stderr.truncated,
        executionBoundary: "hosted Vercel Sandbox; network deny-all; no trusted credentials",
        note: "Only Node's built-in test discovery was invoked. package.json scripts and dependency installation were not run.",
      };
    } catch (error) {
      if (ctx.abortSignal?.aborted) {
        throw new Error("Project test execution was cancelled.");
      }
      if (timeoutSignal.aborted) {
        throw new Error("Project test execution exceeded the 30-second limit and was terminated.");
      }
      throw new Error(`Project test execution could not complete: ${error instanceof Error ? error.message : "unknown sandbox error"}`);
    }
  },
});
