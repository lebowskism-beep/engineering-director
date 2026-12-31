import { createPrivateKey } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { AxiomRuntimeClient } from "../src/axiom/runtime-client.js";
import { LocalTaskExecutor } from "../src/axiom/local-task-executor.js";
import { AxiomRuntimeWorker } from "../src/axiom/runtime-worker.js";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

async function readPrivateKey(path: string) {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error("Axiom runtime private key must be a regular, non-symlink file.");
  }
  if ((metadata.mode & 0o077) !== 0) {
    throw new Error("Axiom runtime private key permissions must be 0600 or stricter.");
  }
  if (typeof process.getuid === "function" && metadata.uid !== process.getuid()) {
    throw new Error("Axiom runtime private key must be owned by the current user.");
  }
  return createPrivateKey(await readFile(path));
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

async function main() {
  const apiBaseUrl = required("AXIOM_API_BASE_URL");
  const runtimeId = required("AXIOM_RUNTIME_ID");
  const keyId = required("AXIOM_RUNTIME_KEY_ID");
  const grantId = required("AXIOM_RUNTIME_GRANT_ID");
  const privateKeyPath = required("AXIOM_RUNTIME_PRIVATE_KEY_PATH");
  const model = process.env.ED_LOCAL_MODEL_ID?.trim() || "qwen35-9b-8k:latest";
  const modelBaseUrl = process.env.ED_LOCAL_MODEL_BASE_URL?.trim() || "http://127.0.0.1:11434/v1";
  const runtimeVersion = process.env.AXIOM_RUNTIME_VERSION?.trim() || "0.1.0";

  const privateKey = await readPrivateKey(privateKeyPath);
  const client = new AxiomRuntimeClient({ baseUrl: apiBaseUrl, runtimeId, keyId, privateKey });
  const executor = new LocalTaskExecutor({ baseUrl: modelBaseUrl, model, runtimeVersion });
  const worker = new AxiomRuntimeWorker({ client, executor, grantId, runtimeVersion, model, leaseSeconds: 300 });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);

  process.stdout.write(`Axiom runtime worker started. Runtime=${runtimeId} Model=${model}\n`);
  try {
    while (!controller.signal.aborted) {
      try {
        const result = await worker.runOnce(controller.signal);
        if (result.kind !== "idle") process.stdout.write(`${JSON.stringify(result)}\n`);
        else await wait(1_000, controller.signal);
      } catch (error) {
        if (controller.signal.aborted) break;
        const message = error instanceof Error ? error.message : "Unknown runtime worker error.";
        process.stderr.write(`Axiom worker iteration failed: ${message.slice(0, 500)}\n`);
        await wait(2_000, controller.signal);
      }
    }
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
  process.stdout.write("Axiom runtime worker stopped.\n");
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Axiom runtime worker failed.";
  process.stderr.write(`Axiom runtime worker could not start: ${message}\n`);
  process.exitCode = 1;
});
