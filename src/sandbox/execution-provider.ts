import { Sandbox } from "@vercel/sandbox";
import type { Writable } from "node:stream";

/**
 * Provider-neutral contract for disposable project-code execution.
 *
 * The application depends on this contract rather than a vendor SDK. Provider
 * adapters must enforce the requested isolation policy and must never inject
 * application credentials into the execution environment.
 */
export interface ExecutionSandboxOptions {
  persistent: false;
  networkPolicy: "deny-all";
  timeout: number;
  resources: { vcpus: 1; memory?: number };
  signal?: AbortSignal;
  image?: string;
}

export interface ExecutionSandboxCommandOptions {
  cmd: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  timeoutMs: number;
  signal?: AbortSignal;
  stdout?: Writable;
  stderr?: Writable;
}

export interface ExecutionSandboxCommandResult {
  exitCode: number;
  stdout(options?: { signal?: AbortSignal }): Promise<string>;
  stderr(options?: { signal?: AbortSignal }): Promise<string>;
}

export interface ExecutionSandbox {
  mkDir(path: string, options?: { signal?: AbortSignal }): Promise<void>;
  writeFiles(
    files: Array<{ path: string; content: Buffer }>,
    options?: { signal?: AbortSignal },
  ): Promise<void>;
  readFileToBuffer(
    input: { path: string },
    options?: { signal?: AbortSignal },
  ): Promise<Buffer | null>;
  runCommand(options: ExecutionSandboxCommandOptions): Promise<ExecutionSandboxCommandResult>;
  snapshot(options?: { signal?: AbortSignal }): Promise<{ snapshotId: string }>;
  stop(): Promise<unknown>;
  delete(): Promise<void>;
}

export interface ExecutionProvider {
  readonly id: string;
  create(options: ExecutionSandboxOptions): Promise<ExecutionSandbox>;
  createFromSnapshot(
    snapshotId: string,
    options: ExecutionSandboxOptions,
  ): Promise<ExecutionSandbox>;
}

type NativeSandbox = Awaited<ReturnType<typeof Sandbox.create>>;

function adaptSandbox(sandbox: NativeSandbox): ExecutionSandbox {
  return {
    mkDir: (path, options) => sandbox.mkDir(path, options),
    writeFiles: (files, options) => sandbox.writeFiles(files, options),
    readFileToBuffer: (input, options) => sandbox.readFileToBuffer(input, options),
    runCommand: (options) => sandbox.runCommand(options),
    snapshot: (options) => sandbox.snapshot(options),
    stop: () => sandbox.stop(),
    delete: async () => { await sandbox.delete(); },
  };
}

function toVercelOptions(options: ExecutionSandboxOptions) {
  return {
    persistent: options.persistent,
    networkPolicy: options.networkPolicy,
    timeout: options.timeout,
    resources: options.resources,
    signal: options.signal,
    ...(options.image ? { image: options.image } : {}),
  };
}

export const vercelExecutionProvider: ExecutionProvider = {
  id: "vercel-sandbox",
  async create(options) {
    return adaptSandbox(await Sandbox.create(toVercelOptions(options)));
  },
  async createFromSnapshot(snapshotId, options) {
    if (!snapshotId || snapshotId.length > 256) {
      throw new Error("The execution snapshot identifier is invalid.");
    }
    const { image: _image, ...snapshotOptions } = toVercelOptions(options);
    return adaptSandbox(await Sandbox.create({
      ...snapshotOptions,
      source: { type: "snapshot", snapshotId },
    }));
  },
};

/**
 * Selects the configured execution provider. Vercel remains the only enabled
 * adapter until another provider passes the same isolation and contract tests.
 * This explicit seam prevents vendor SDK calls from spreading through tools.
 */
export function isVercelExecutionProviderEnabled(
  value: string | undefined = process.env.ENGINEERING_DIRECTOR_EXECUTION_PROVIDER,
): boolean {
  return value === "vercel";
}

export function getExecutionProvider(): ExecutionProvider {
  const configured = process.env.ENGINEERING_DIRECTOR_EXECUTION_PROVIDER;
  if (!isVercelExecutionProviderEnabled(configured)) {
    if (configured === undefined || configured === "") {
      throw new Error(
        "Disposable hosted execution is disabled by default. Set ENGINEERING_DIRECTOR_EXECUTION_PROVIDER=vercel only after explicitly authorizing the metered Vercel Sandbox upgrade.",
      );
    }
    throw new Error(
      `Execution provider "${configured}" is not installed. No fallback provider will be selected implicitly.`,
    );
  }
  if (process.env.VERCEL !== "1") {
    throw new Error("Hosted disposable execution is available only in the configured hosted runtime.");
  }
  return vercelExecutionProvider;
}

/**
 * The Bob tool is allowed to use only the connected team's included Hobby
 * sandbox allowance. This is deliberately separate from the metered runner
 * switch used by project tests and dependency installation. The flag is set
 * only on the verified Hobby preview environment; never set it on Pro or
 * Enterprise projects without revisiting the spend policy.
 */
export function isVercelHobbySandboxEnabled(
  value: string | undefined = process.env.ENGINEERING_DIRECTOR_HOBBY_SANDBOX,
): boolean {
  return value === "1" && process.env.VERCEL === "1";
}

export function getHobbyExecutionProvider(): ExecutionProvider {
  if (!isVercelHobbySandboxEnabled()) {
    throw new Error(
      "Bob modeling requires the explicitly enabled Vercel Hobby sandbox allowance in the hosted preview runtime.",
    );
  }
  return vercelExecutionProvider;
}
