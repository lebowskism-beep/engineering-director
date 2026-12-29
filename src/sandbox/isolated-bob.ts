import { createHash } from "node:crypto";
import type { ExecutionSandbox, ExecutionSandboxOptions } from "./execution-provider.js";

export const BOB_VERSION = "1.3.3";
export const BOB_SOURCE_COMMIT = "7534cf796d80b7f8e25a39d527825c07d521bb35";
export const BOB_BINARY_SHA256 = "4dddf1efefe726e28ce609f941261d51837717cc09961dfd063032f098e5d7d0";
export const BOB_BINARY_URL =
  `https://raw.githubusercontent.com/Bndrwe/bob/${BOB_SOURCE_COMMIT}/dist/bob-linux-x86_64`;

export const MAX_BOB_SCRIPT_BYTES = 100_000;
export const MAX_BOB_ARTIFACT_BYTES = 2_200_000;
export const BOB_SANDBOX_TIMEOUT_MS = 120_000;
export const BOB_COMMAND_TIMEOUT_MS = 60_000;
export const BOB_OUTPUT_LIMIT_BYTES = 64_000;

export interface BobModelInput {
  script: string;
  requireWatertight?: boolean;
}

export interface BobPartDiagnostic {
  faces?: number;
  watertight?: boolean;
  volume?: number;
  bbox_min?: number[];
  bbox_max?: number[];
  [key: string]: unknown;
}

export interface BobModelReport {
  status: "built" | "validation_failed";
  bobVersion: string;
  sourceCommit: string;
  binarySha256: string;
  diagnostics: {
    parts: Record<string, BobPartDiagnostic>;
    warnings: string[];
    elapsedMs?: number;
  };
  glb?: {
    filename: "model.glb";
    mediaType: "model/gltf-binary";
    bytes: number;
    sha256: string;
    base64: string;
    meshes: number;
    nodes: number;
  };
  preview?: {
    filename: "preview.png";
    mediaType: "image/png";
    bytes: number;
    sha256: string;
    base64: string;
    width: number;
    height: number;
  };
  script: string;
}

export interface BobSandbox extends Pick<
  ExecutionSandbox,
  "writeFiles" | "runCommand" | "readFileToBuffer" | "delete"
> {}

export interface IsolatedBobDependencies {
  createSandbox(options: ExecutionSandboxOptions): Promise<BobSandbox>;
  fetch?: typeof fetch;
  /** Test seam; production callers must use the pinned upstream digest. */
  expectedBinarySha256?: string;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function validateScript(script: string): number {
  if (typeof script !== "string" || script.trim().length === 0 || script.includes("\u0000")) {
    throw new Error("Bob modeling script must be non-empty UTF-8 text without NUL bytes.");
  }
  const bytes = Buffer.byteLength(script, "utf8");
  if (bytes > MAX_BOB_SCRIPT_BYTES) {
    throw new Error(`Bob modeling scripts are limited to ${MAX_BOB_SCRIPT_BYTES} bytes.`);
  }
  return bytes;
}

async function loadBobBinary(
  fetchImpl: typeof fetch,
  expectedSha256: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  const downloadSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
    : AbortSignal.timeout(15_000);
  const response = await fetchImpl(BOB_BINARY_URL, {
    signal: downloadSignal,
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Pinned Bob binary download failed with HTTP ${response.status}.`);
  }
  if (!response.body) {
    throw new Error("Pinned Bob binary response did not contain a body.");
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      totalBytes += item.value.byteLength;
      if (totalBytes > 2_000_000) {
        await reader.cancel();
        throw new Error("Pinned Bob binary exceeds the 2-MB download limit.");
      }
      chunks.push(Buffer.from(item.value));
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = Buffer.concat(chunks, totalBytes);
  if (bytes.length === 0) {
    throw new Error("Pinned Bob binary has an invalid size.");
  }
  const actual = sha256(bytes);
  if (actual !== expectedSha256) {
    throw new Error("Pinned Bob binary SHA-256 verification failed.");
  }
  return bytes;
}

function bounded(value: string, limit = BOB_OUTPUT_LIMIT_BYTES): string {
  return Buffer.byteLength(value, "utf8") <= limit
    ? value
    : Buffer.from(value, "utf8").subarray(0, limit).toString("utf8") + "\n[output truncated]";
}

function parseDiagnostics(stdout: string): {
  parts: Record<string, BobPartDiagnostic>;
  warnings: string[];
  elapsedMs?: number;
} {
  const firstLine = stdout.split(/\r?\n/, 1)[0] ?? "";
  let value: unknown;
  try {
    value = JSON.parse(firstLine);
  } catch {
    throw new Error("Bob did not return its expected JSON diagnostics.");
  }
  if (typeof value !== "object" || value === null || !("ok" in value) || value.ok !== true) {
    throw new Error("Bob did not report a successful model evaluation.");
  }
  const record = value as Record<string, unknown>;
  const partsValue = record.parts;
  if (typeof partsValue !== "object" || partsValue === null || Array.isArray(partsValue)) {
    throw new Error("Bob returned invalid part diagnostics.");
  }
  const parts = partsValue as Record<string, BobPartDiagnostic>;
  if (Object.keys(parts).length === 0) {
    throw new Error("Bob produced no model parts.");
  }
  const warnings = Array.isArray(record.warnings)
    ? record.warnings.filter((item): item is string => typeof item === "string").slice(0, 100)
    : [];
  return {
    parts,
    warnings,
    ...(typeof record.elapsed_ms === "number" ? { elapsedMs: record.elapsed_ms } : {}),
  };
}

function parseGlb(bytes: Buffer): { meshes: number; nodes: number } {
  if (bytes.length < 20 || bytes.toString("ascii", 0, 4) !== "glTF") {
    throw new Error("Bob's model output is not a GLB file.");
  }
  if (bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(8) !== bytes.length) {
    throw new Error("Bob's GLB header or declared length is invalid.");
  }
  const jsonLength = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(16) !== 0x4e4f534a || jsonLength < 2 || 20 + jsonLength > bytes.length) {
    throw new Error("Bob's GLB JSON chunk is invalid.");
  }
  let document: unknown;
  try {
    document = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString("utf8").trim());
  } catch {
    throw new Error("Bob's GLB JSON chunk could not be parsed.");
  }
  if (typeof document !== "object" || document === null) {
    throw new Error("Bob's GLB document is invalid.");
  }
  const gltf = document as {
    asset?: { version?: unknown };
    meshes?: unknown[];
    nodes?: unknown[];
    buffers?: Array<{ byteLength?: unknown }>;
  };
  if (gltf.asset?.version !== "2.0" || !Array.isArray(gltf.meshes) || gltf.meshes.length === 0 ||
      !Array.isArray(gltf.nodes) || gltf.nodes.length === 0 ||
      !Array.isArray(gltf.buffers) || gltf.buffers.length === 0) {
    throw new Error("Bob's GLB is missing its glTF 2.0 asset, meshes, nodes, or binary buffer.");
  }
  const binaryOffset = 20 + jsonLength;
  if (binaryOffset + 8 > bytes.length) {
    throw new Error("Bob's GLB is missing its binary geometry chunk.");
  }
  const binaryLength = bytes.readUInt32LE(binaryOffset);
  const binaryType = bytes.readUInt32LE(binaryOffset + 4);
  if (binaryType !== 0x004e4942 || binaryLength < 1 ||
      binaryOffset + 8 + binaryLength !== bytes.length ||
      typeof gltf.buffers[0]?.byteLength !== "number" ||
      gltf.buffers[0].byteLength > binaryLength) {
    throw new Error("Bob's GLB binary geometry chunk is invalid.");
  }
  return { meshes: gltf.meshes.length, nodes: gltf.nodes.length };
}

function parsePng(bytes: Buffer): { width: number; height: number } {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length < 24 || !bytes.subarray(0, 8).equals(signature) ||
      bytes.toString("ascii", 12, 16) !== "IHDR") {
    throw new Error("Bob's preview output is not a valid PNG header.");
  }
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  if (width < 1 || height < 1 || width > 8000 || height > 8000) {
    throw new Error("Bob's preview dimensions are outside the supported limit.");
  }
  return { width, height };
}

export interface BobSpecReport {
  bobVersion: string;
  sourceCommit: string;
  binarySha256: string;
  topic: string | null;
  output: string;
}

export async function runBobSpecInIsolatedSandbox(
  input: { topic?: string },
  dependencies: IsolatedBobDependencies,
  signal?: AbortSignal,
): Promise<BobSpecReport> {
  const topic = input.topic?.trim() ?? "";
  if (topic.length > 120 || /[\u0000-\u001f\u007f]/.test(topic)) {
    throw new Error("Bob spec topic is invalid or exceeds 120 characters.");
  }
  const topicArgs = topic ? topic.split(/\s+/) : [];
  if (topicArgs.some((item) => !/^[a-zA-Z0-9_-]+$/.test(item))) {
    throw new Error("Bob spec topics may contain only letters, numbers, underscores, and hyphens.");
  }
  if (signal?.aborted) throw signal.reason ?? new Error("Bob spec lookup was cancelled.");

  const fetchImpl = dependencies.fetch ?? globalThis.fetch;
  const binarySha = dependencies.expectedBinarySha256 ?? BOB_BINARY_SHA256;
  const binary = await loadBobBinary(fetchImpl, binarySha, signal);
  const sandbox = await dependencies.createSandbox({
    persistent: false,
    networkPolicy: "deny-all",
    timeout: BOB_SANDBOX_TIMEOUT_MS,
    resources: { vcpus: 1, memory: 2_048 },
    signal,
  });
  let primaryError: unknown;
  try {
    await sandbox.writeFiles([{ path: "bob", content: binary }]);
    const chmod = await sandbox.runCommand({
      cmd: "chmod",
      args: ["0555", "bob"],
      cwd: "/vercel/sandbox",
      timeoutMs: 5_000,
      signal,
    });
    if (chmod.exitCode !== 0) {
      throw new Error("The isolated sandbox could not prepare the verified Bob binary.");
    }
    const version = await sandbox.runCommand({
      cmd: "/vercel/sandbox/bob",
      args: ["--version"],
      cwd: "/vercel/sandbox",
      timeoutMs: 5_000,
      signal,
    });
    const versionText = bounded(await version.stdout(), 1024).trim();
    if (version.exitCode !== 0 || !versionText.includes(BOB_VERSION)) {
      throw new Error("The isolated Bob binary version did not match the pinned release.");
    }
    const result = await sandbox.runCommand({
      cmd: "/vercel/sandbox/bob",
      args: ["spec", ...topicArgs],
      cwd: "/vercel/sandbox",
      timeoutMs: 15_000,
      signal,
    });
    const output = bounded(await result.stdout(), BOB_OUTPUT_LIMIT_BYTES);
    if (result.exitCode !== 0) {
      throw new Error(`Bob spec lookup failed (exit ${result.exitCode}). ${bounded(await result.stderr(), 4_000)}`);
    }
    return {
      bobVersion: BOB_VERSION,
      sourceCommit: BOB_SOURCE_COMMIT,
      binarySha256: binarySha,
      topic: topic || null,
      output,
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await sandbox.delete();
    } catch (cleanupError) {
      if (primaryError === undefined) {
        throw new Error("The isolated Bob sandbox could not be deleted after spec lookup.", {
          cause: cleanupError,
        });
      }
    }
  }
}

export async function runBobModelInIsolatedSandbox(
  input: BobModelInput,
  dependencies: IsolatedBobDependencies,
  signal?: AbortSignal,
): Promise<BobModelReport> {
  validateScript(input.script);
  if (signal?.aborted) throw signal.reason ?? new Error("Bob modeling was cancelled.");

  const fetchImpl = dependencies.fetch ?? globalThis.fetch;
  const binarySha = dependencies.expectedBinarySha256 ?? BOB_BINARY_SHA256;
  const binary = await loadBobBinary(fetchImpl, binarySha, signal);
  const sandbox = await dependencies.createSandbox({
    persistent: false,
    networkPolicy: "deny-all",
    timeout: BOB_SANDBOX_TIMEOUT_MS,
    resources: { vcpus: 1, memory: 2_048 },
    signal,
  });

  let primaryError: unknown;
  try {
    await sandbox.writeFiles([
      { path: "bob", content: binary },
      { path: "model.pipe", content: Buffer.from(input.script, "utf8") },
    ]);
    const chmod = await sandbox.runCommand({
      cmd: "chmod",
      args: ["0555", "bob"],
      cwd: "/vercel/sandbox",
      timeoutMs: 5_000,
      signal,
    });
    if (chmod.exitCode !== 0) {
      throw new Error("The isolated sandbox could not prepare the verified Bob binary.");
    }

    const version = await sandbox.runCommand({
      cmd: "/vercel/sandbox/bob",
      args: ["--version"],
      cwd: "/vercel/sandbox",
      timeoutMs: 5_000,
      signal,
    });
    const versionText = bounded(await version.stdout(), 1024).trim();
    if (version.exitCode !== 0 || !versionText.includes(BOB_VERSION)) {
      throw new Error("The isolated Bob binary version did not match the pinned release.");
    }

    const evaluation = await sandbox.runCommand({
      cmd: "/vercel/sandbox/bob",
      args: ["eval", "--json", "--scene", "--out", "model.glb", "model.pipe"],
      cwd: "/vercel/sandbox",
      timeoutMs: BOB_COMMAND_TIMEOUT_MS,
      signal,
    });
    const stdout = bounded(await evaluation.stdout());
    const stderr = bounded(await evaluation.stderr());
    if (evaluation.exitCode !== 0) {
      throw new Error(`Bob model evaluation failed (exit ${evaluation.exitCode}).\n${stderr || stdout}`);
    }
    const diagnostics = parseDiagnostics(stdout);
    const nonWatertight = Object.entries(diagnostics.parts)
      .filter(([, part]) => part.watertight !== true)
      .map(([name]) => name);
    if (input.requireWatertight && nonWatertight.length > 0) {
      return {
        status: "validation_failed",
        bobVersion: BOB_VERSION,
        sourceCommit: BOB_SOURCE_COMMIT,
        binarySha256: binarySha,
        diagnostics: {
          ...diagnostics,
          warnings: [...diagnostics.warnings, `Non-watertight parts: ${nonWatertight.join(", ")}.`],
        },
        script: input.script,
      };
    }

    const render = await sandbox.runCommand({
      cmd: "/vercel/sandbox/bob",
      args: ["render", "--out", "preview.png", "--preview", "model.pipe"],
      cwd: "/vercel/sandbox",
      timeoutMs: BOB_COMMAND_TIMEOUT_MS,
      signal,
    });
    if (render.exitCode !== 0) {
      throw new Error(`Bob preview rendering failed (exit ${render.exitCode}).\n${bounded(await render.stderr())}`);
    }

    const sizeCheck = await sandbox.runCommand({
      cmd: "stat",
      args: ["-c", "%s", "model.glb", "preview.png"],
      cwd: "/vercel/sandbox",
      timeoutMs: 5_000,
      signal,
    });
    const sizes = (await sizeCheck.stdout()).trim().split(/\r?\n/).map((value) => Number(value));
    if (sizeCheck.exitCode !== 0 || sizes.length !== 2 ||
        sizes.some((value) => !Number.isSafeInteger(value) || value < 1) ||
        sizes[0] + sizes[1] > MAX_BOB_ARTIFACT_BYTES) {
      throw new Error(`Bob artifacts exceed the combined ${MAX_BOB_ARTIFACT_BYTES}-byte attachment limit or have invalid file sizes.`);
    }
    const [glbBytes, previewBytes] = await Promise.all([
      sandbox.readFileToBuffer({ path: "/vercel/sandbox/model.glb" }),
      sandbox.readFileToBuffer({ path: "/vercel/sandbox/preview.png" }),
    ]);
    if (!glbBytes || !previewBytes || glbBytes.byteLength !== sizes[0] ||
        previewBytes.byteLength !== sizes[1]) {
      throw new Error("Bob artifact bytes did not match their bounded on-disk sizes.");
    }
    const glb = parseGlb(glbBytes);
    const preview = parsePng(previewBytes);
    return {
      status: "built",
      bobVersion: BOB_VERSION,
      sourceCommit: BOB_SOURCE_COMMIT,
      binarySha256: binarySha,
      diagnostics,
      glb: {
        filename: "model.glb",
        mediaType: "model/gltf-binary",
        bytes: glbBytes.byteLength,
        sha256: sha256(glbBytes),
        base64: glbBytes.toString("base64"),
        ...glb,
      },
      preview: {
        filename: "preview.png",
        mediaType: "image/png",
        bytes: previewBytes.byteLength,
        sha256: sha256(previewBytes),
        base64: previewBytes.toString("base64"),
        ...preview,
      },
      script: input.script,
    };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      await sandbox.delete();
    } catch (cleanupError) {
      if (primaryError === undefined) {
        throw new Error("The isolated Bob sandbox could not be deleted after modeling.", {
          cause: cleanupError,
        });
      }
    }
  }
}
