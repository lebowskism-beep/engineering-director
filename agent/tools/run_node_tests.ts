import { defineTool } from "eve/tools";
import { z } from "zod";
import { parseRepositoryTarget } from "../../src/security/repository-target.js";

const COMMAND_TIMEOUT_MS = 30_000;
const MAX_OUTPUT_BYTES = 16_000;

function boundedOutput(value: string): { text: string; truncated: boolean } {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.byteLength <= MAX_OUTPUT_BYTES) {
    return { text: value, truncated: false };
  }
  return {
    text: bytes.subarray(0, MAX_OUTPUT_BYTES).toString("utf8") + "\n[output truncated]",
    truncated: true,
  };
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
      const result = await sandbox.run({
        command: "node",
        args: ["--test", "--test-reporter=dot"],
        cwd: workingDirectory,
        abortSignal,
      });
      const stdout = boundedOutput(result.stdout ?? "");
      const stderr = boundedOutput(result.stderr ?? "");
      const timedOut = timeoutSignal.aborted && !ctx.abortSignal?.aborted;

      return {
        repository: target.canonical,
        command: "node --test --test-reporter=dot",
        status: result.exitCode === 0 ? "passed" : "failed",
        exitCode: result.exitCode,
        timedOut,
        durationMs: result.durationMs ?? null,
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
