import { validRange } from "semver";
import {
  verifyNpmArtifactIntegrity,
} from "./npm-integrity.js";
import { validateNpmTarballUrl } from "./npm-acquisition.js";

export const NPM_CLI_METADATA_TIMEOUT_MS = 10_000;
export const MAX_NPM_CLI_METADATA_BYTES = 1024 * 1024;

export interface NpmCliRegistryMetadata {
  name: "npm";
  version: string;
  nodeEngine: string;
  tarballUrl: string;
  integrity: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseExactVersion(value: string): string {
  if (!/^\d+\.\d+\.\d+$/.test(value)) {
    throw new Error("The npm CLI toolchain requires an exact major.minor.patch version.");
  }
  return value;
}

/**
 * Validates one version-specific registry document. Registry metadata is
 * untrusted input: callers must not use its URL or integrity until every
 * identity, origin, engine, and SRI check has passed.
 */
export function validateNpmCliRegistryMetadata(
  value: unknown,
  requestedVersion: string,
): NpmCliRegistryMetadata {
  const version = parseExactVersion(requestedVersion);
  if (!isRecord(value) || value.name !== "npm" || value.version !== version) {
    throw new Error("The npm registry metadata does not identify the exact requested npm package version.");
  }

  if (!isRecord(value.engines) || typeof value.engines.node !== "string") {
    throw new Error("The npm CLI registry metadata is missing its Node.js engine range.");
  }
  const nodeEngine = value.engines.node;
  if (nodeEngine.length === 0 || nodeEngine.length > 256 || validRange(nodeEngine) === null) {
    throw new Error("The npm CLI registry metadata contains an invalid Node.js engine range.");
  }

  if (!isRecord(value.dist) ||
    typeof value.dist.tarball !== "string" ||
    value.dist.tarball.length > 2_048 ||
    typeof value.dist.integrity !== "string" ||
    value.dist.integrity.length > 4_096
  ) {
    throw new Error("The npm CLI registry metadata is missing bounded tarball or integrity fields.");
  }

  const tarballUrl = validateNpmTarballUrl(value.dist.tarball);
  if (tarballUrl.pathname !== `/npm/-/npm-${version}.tgz`) {
    throw new Error("The npm CLI tarball URL does not match the exact requested package version.");
  }

  const integrityCheck = verifyNpmArtifactIntegrity(value.dist.integrity, new Uint8Array([0]));
  if (
    integrityCheck.status === "missing" ||
    integrityCheck.status === "malformed" ||
    integrityCheck.algorithm === null ||
    integrityCheck.weak
  ) {
    throw new Error("The npm CLI registry metadata must contain valid strong SRI integrity.");
  }

  return {
    name: "npm",
    version,
    nodeEngine,
    tarballUrl: tarballUrl.href,
    integrity: value.dist.integrity,
  };
}

async function readBoundedMetadataBody(response: Response): Promise<Uint8Array> {
  const body = response.body;
  if (!body) throw new Error("The npm registry metadata response has no body.");

  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength)) {
      throw new Error("The npm registry returned an invalid metadata Content-Length.");
    }
    const declared = Number(contentLength);
    if (!Number.isSafeInteger(declared) || declared > MAX_NPM_CLI_METADATA_BYTES) {
      throw new Error("The npm CLI registry metadata exceeds the 1 MiB response limit.");
    }
  }

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      totalBytes += result.value.byteLength;
      if (totalBytes > MAX_NPM_CLI_METADATA_BYTES) {
        throw new Error("The npm CLI registry metadata exceeded the 1 MiB streaming response limit.");
      }
      chunks.push(result.value);
    }
    if (contentLength !== null && totalBytes !== Number(contentLength)) {
      throw new Error("The npm CLI registry metadata length did not match Content-Length.");
    }
    if (totalBytes === 0) {
      throw new Error("The npm registry returned empty metadata.");
    }
    const output = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}

/**
 * Fetches exact-version npm CLI metadata from the fixed public registry.
 * This function only reads metadata; artifact download and SRI verification
 * are separate steps using the trusted tarball downloader.
 */
export async function fetchNpmCliRegistryMetadata(
  requestedVersion: string,
  options: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<NpmCliRegistryMetadata> {
  const version = parseExactVersion(requestedVersion);
  if (options.signal?.aborted) {
    const error = new Error("The npm CLI metadata request was cancelled.");
    error.name = "AbortError";
    throw error;
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(NPM_CLI_METADATA_TIMEOUT_MS);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;
  const response = await fetchImpl(
    `https://registry.npmjs.org/npm/${version}`,
    {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      signal,
    },
  );

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("The npm registry redirected the CLI metadata request; redirects are not permitted.");
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The npm registry returned HTTP ${response.status} for npm CLI metadata.`);
  }

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("application/json")) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("The npm registry returned a non-JSON metadata content type.");
  }

  const bytes = await readBoundedMetadataBody(response);
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("The npm registry returned invalid UTF-8 or malformed JSON metadata.");
  }
  return validateNpmCliRegistryMetadata(parsed, version);
}
