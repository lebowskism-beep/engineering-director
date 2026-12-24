import { Writable } from "node:stream";
import {
  MAX_WORKSPACE_FILE_BYTES,
  validateWorkspaceText,
  workspaceFilePath,
} from "./workspace-path.js";

export const MAX_ISOLATED_TEST_FILES = 400;
export const MAX_ISOLATED_TEST_BYTES = 20_000_000;
export const MAX_ISOLATED_TEST_OUTPUT_BYTES = 16_000;
export const ISOLATED_TEST_TIMEOUT_MS = 30_000;
export const ISOLATED_SANDBOX_TIMEOUT_MS = 60_000;

export interface IsolatedTestFile {
  path: string;
  content: string;
}

export interface IsolatedSandboxCreateOptions {
  persistent: false;
  networkPolicy: "deny-all";
  timeout: number;
  resources: { vcpus: 1 };
  signal?: AbortSignal;
}

export interface IsolatedSandboxCommandOptions {
  cmd: string;
  args: string[];
  cwd: string;
  timeoutMs: number;
  signal?: AbortSignal;
  stdout: Writable;
  stderr: Writable;
}

export interface IsolatedNodeTestSandbox {
  writeFiles(files: Array<{ path: string; content: Buffer }>): Promise<void>;
  runCommand(options: IsolatedSandboxCommandOptions): Promise<{ exitCode: number }>;
  delete(): Promise<void>;
}

export interface IsolatedNodeTestDependencies {
  createSandbox(options: IsolatedSandboxCreateOptions): Promise<IsolatedNodeTestSandbox>;
}

export interface IsolatedNodeTestReport {
  status: "passed" | "failed" | "blocked";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  filesTransferred: number;
  bytesTransferred: number;
  durationMs: number;
  reason?: string;
}

interface BoundedOutput {
  stream: Writable;
  text(): string;
  truncated(): boolean;
}

function boundedOutput(limit: number): BoundedOutput {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let wasTruncated = false;
  const stream = new Writable({
    write(chunk: Buffer | string, encoding, callback) {
      const buffer = Buffer.isBuffer(chunk)
        ? Buffer.from(chunk)
        : Buffer.from(chunk, encoding);
      const remaining = Math.max(0, limit - bytes);
      if (remaining > 0) {
        const accepted = buffer.subarray(0, remaining);
        chunks.push(accepted);
        bytes += accepted.byteLength;
      }
      if (buffer.byteLength > remaining) wasTruncated = true;
      callback();
    },
  });
  return {
    stream,
    text: () => Buffer.concat(chunks).toString("utf8"),
    truncated: () => wasTruncated,
  };
}

const HIGH_CONFIDENCE_SECRET_PATTERNS = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/,
];

export function containsHighConfidenceSecret(content: string): boolean {
  return HIGH_CONFIDENCE_SECRET_PATTERNS.some((pattern) => pattern.test(content));
}

export function isSensitiveWorkspacePath(path: string): boolean {
  const segments = path.toLowerCase().split("/");
  const base = segments.at(-1) ?? "";
  if (segments.some((segment) =>
    [".aws", ".ssh", ".azure", ".kube", ".docker"].includes(segment)
  )) return true;
  if (
    segments.includes(".config") &&
    segments.some((segment) => ["gcloud", "gh", "azure"].includes(segment))
  ) return true;
  if ([
    ".npmrc",
    ".pypirc",
    ".netrc",
    ".git-credentials",
    "application_default_credentials.json",
  ].includes(base)) return true;
  if (base === ".env" || (
    base.startsWith(".env.") &&
    ![".env.example", ".env.sample", ".env.template"].includes(base)
  )) return true;
  if (
    ["id_rsa", "id_ed25519", "credentials", "credentials.json"].includes(base) ||
    /^service-account.*\.json$/.test(base) ||
    /^secrets?\.(json|ya?ml)$/.test(base) ||
    /\.(pem|key|p12|pfx|p8|jks|keystore|token)$/.test(base)
  ) return true;
  return false;
}

export function isNodeTestFile(path: string): boolean {
  const normalized = path.replace(/\\/g, "/");
  const base = normalized.split("/").at(-1) ?? "";
  if (!/\.(?:cjs|mjs|js)$/.test(base)) return false;
  return (
    /\.(?:test|spec)\.(?:cjs|mjs|js)$/.test(base) ||
    /^(?:test-.+|.+-test)\.(?:cjs|mjs|js)$/.test(base) ||
    /^test\//.test(normalized)
  );
}

function hasDeclaredDependencies(files: IsolatedTestFile[]): boolean {
  const manifest = files.find((file) => file.path === "package.json");
  if (!manifest) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifest.content);
  } catch {
    return true;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return true;
  const record = parsed as Record<string, unknown>;
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const value = record[field];
    if (value === undefined) continue;
    if (typeof value !== "object" || value === null || Array.isArray(value)) return true;
    if (Object.keys(value).length > 0) return true;
  }
  return false;
}

function validateFiles(repository: string, files: IsolatedTestFile[]): {
  bytes: number;
  reason?: string;
} {
  if (files.length === 0) return { bytes: 0, reason: "No staged workspace files are available." };
  if (files.length > MAX_ISOLATED_TEST_FILES) {
    return { bytes: 0, reason: "The workspace exceeds the 400-file isolated transfer limit." };
  }
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const file of files) {
    try {
      workspaceFilePath(repository, file.path);
      const size = validateWorkspaceText(file.content);
      if (size > MAX_WORKSPACE_FILE_BYTES) {
        return { bytes: totalBytes, reason: "A workspace file exceeds the 100 KB transfer limit." };
      }
      if (seen.has(file.path)) {
        return { bytes: totalBytes, reason: "The workspace contains duplicate file paths." };
      }
      seen.add(file.path);
      if (isSensitiveWorkspacePath(file.path)) {
        return { bytes: totalBytes, reason: "The workspace contains a file path that may hold credentials; isolated execution is blocked." };
      }
      if (containsHighConfidenceSecret(file.content)) {
        return { bytes: totalBytes, reason: "A workspace file contains a high-confidence credential pattern; isolated execution is blocked." };
      }
      totalBytes += size;
      if (totalBytes > MAX_ISOLATED_TEST_BYTES) {
        return { bytes: totalBytes, reason: "The workspace exceeds the 20 MB isolated transfer limit." };
      }
    } catch {
      return { bytes: totalBytes, reason: "The workspace contains an invalid file path or non-text file." };
    }
  }
  if (hasDeclaredDependencies(files)) {
    return {
      bytes: totalBytes,
      reason: "This first isolated runner does not install dependencies. Projects with declared npm dependencies remain blocked until trusted dependency provisioning is available.",
    };
  }
  if (!files.some((file) => isNodeTestFile(file.path))) {
    return {
      bytes: totalBytes,
      reason: "No supported JavaScript Node.js test files were found. This runner uses Node's built-in test discovery only.",
    };
  }
  return { bytes: totalBytes };
}

export async function runNodeTestsInIsolatedSandbox(
  input: { repository: string; files: IsolatedTestFile[] },
  dependencies: IsolatedNodeTestDependencies,
  signal?: AbortSignal,
): Promise<IsolatedNodeTestReport> {
  const startedAt = Date.now();
  const validation = validateFiles(input.repository, input.files);
  if (validation.reason) {
    return {
      status: "blocked",
      exitCode: null,
      stdout: "",
      stderr: "",
      stdoutTruncated: false,
      stderrTruncated: false,
      filesTransferred: 0,
      bytesTransferred: 0,
      durationMs: Date.now() - startedAt,
      reason: validation.reason,
    };
  }

  const sandbox = await dependencies.createSandbox({
    persistent: false,
    networkPolicy: "deny-all",
    timeout: ISOLATED_SANDBOX_TIMEOUT_MS,
    resources: { vcpus: 1 },
    signal,
  });
  const stdout = boundedOutput(MAX_ISOLATED_TEST_OUTPUT_BYTES);
  const stderr = boundedOutput(MAX_ISOLATED_TEST_OUTPUT_BYTES);
  let primaryError: unknown;
  try {
    const projectRoot = "/vercel/sandbox/project";
    await sandbox.writeFiles(input.files.map((file) => ({
      path: `${projectRoot}/${file.path}`,
      content: Buffer.from(file.content, "utf8"),
    })));
    const result = await sandbox.runCommand({
      cmd: "node",
      args: ["--test", "--test-reporter=dot"],
      cwd: projectRoot,
      timeoutMs: ISOLATED_TEST_TIMEOUT_MS,
      signal,
      stdout: stdout.stream,
      stderr: stderr.stream,
    });
    return {
      status: result.exitCode === 0 ? "passed" : "failed",
      exitCode: result.exitCode,
      stdout: stdout.text(),
      stderr: stderr.text(),
      stdoutTruncated: stdout.truncated(),
      stderrTruncated: stderr.truncated(),
      filesTransferred: input.files.length,
      bytesTransferred: validation.bytes,
      durationMs: Date.now() - startedAt,
      ...(result.exitCode === 0 ? {} : {
        reason: "Node's built-in test runner exited unsuccessfully or exceeded its 30-second command timeout.",
      }),
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await sandbox.delete();
    } catch (cleanupError) {
      if (primaryError === undefined) {
        throw new Error("The isolated test sandbox could not be deleted after execution.", {
          cause: cleanupError,
        });
      }
    }
  }
}
