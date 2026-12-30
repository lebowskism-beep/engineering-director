import {
  MAX_NPM_ARTIFACT_BYTES,
  verifyNpmArtifactIntegrity,
} from "./npm-integrity.js";

export const NPM_ARTIFACT_REQUEST_TIMEOUT_MS = 30_000;
const NPM_REGISTRY_ORIGIN = "https://registry.npmjs.org";

export interface AcquiredNpmArtifact {
  bytes: Uint8Array;
  byteLength: number;
  integrityAlgorithm: "sha1" | "sha256" | "sha384" | "sha512";
}

export function validateNpmTarballUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("The locked npm tarball URL is invalid.");
  }

  const authority = /^https:\/\/([^/?#]*)/i.exec(value)?.[1];
  const hasUnsafeUrlCharacters = value.split("").some((character) => {
    const code = character.charCodeAt(0);
    return code <= 32 || code === 127 ||
      character === "\\" || character === "?" || character === "#";
  });
  if (
    !authority ||
    authority.includes("@") ||
    hasUnsafeUrlCharacters ||
    url.origin !== NPM_REGISTRY_ORIGIN ||
    url.username.length > 0 ||
    url.password.length > 0 ||
    url.search.length > 0 ||
    url.hash.length > 0 ||
    !url.pathname.endsWith(".tgz")
  ) {
    throw new Error("Only HTTPS tarballs on the default registry.npmjs.org origin are allowed.");
  }

  return url;
}

function declaredContentLength(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (raw === null) return null;
  if (!/^\d+$/.test(raw)) {
    throw new Error("The package registry returned an invalid Content-Length header.");
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new Error("The package registry returned an unsafe Content-Length value.");
  }
  if (value > MAX_NPM_ARTIFACT_BYTES) {
    throw new Error("The package artifact exceeds the 50 MiB download limit.");
  }
  return value;
}

async function readBoundedBody(response: Response): Promise<Uint8Array> {
  const body = response.body;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let totalBytes = 0;
  const chunks: Buffer[] = [];

  try {
    const expectedLength = declaredContentLength(response);
    if (expectedLength === 0) {
      throw new Error("The package registry returned an empty artifact.");
    }
    if (body === null) {
      throw new Error("The package registry response has no artifact body.");
    }

    reader = body.getReader();
    while (true) {
      const result = await reader.read();
      if (result.done) break;
      totalBytes += result.value.byteLength;
      if (totalBytes > MAX_NPM_ARTIFACT_BYTES) {
        throw new Error("The package artifact exceeded the 50 MiB streaming download limit.");
      }
      chunks.push(Buffer.from(result.value));
    }

    if (totalBytes === 0) {
      throw new Error("The package registry returned an empty artifact.");
    }
    if (expectedLength !== null && totalBytes !== expectedLength) {
      throw new Error("The package artifact length did not match Content-Length.");
    }
    return Buffer.concat(chunks, totalBytes);
  } catch (error) {
    if (reader) {
      await reader.cancel().catch(() => undefined);
    } else {
      await body?.cancel().catch(() => undefined);
    }
    throw error;
  } finally {
    reader?.releaseLock();
  }
}

/**
 * Fetches one npm tarball from the fixed public registry in the trusted runtime.
 * It never follows redirects, sends credentials, or installs/extracts packages.
 */
export async function fetchVerifiedNpmArtifact(
  resolvedUrl: string,
  integrity: string | null | undefined,
  options: {
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<AcquiredNpmArtifact> {
  const url = validateNpmTarballUrl(resolvedUrl);
  const metadataCheck = verifyNpmArtifactIntegrity(integrity, new Uint8Array([0]));
  if (metadataCheck.status === "missing" || metadataCheck.status === "malformed") {
    throw new Error(`Package integrity metadata is ${metadataCheck.status}.`);
  }
  if (metadataCheck.weak) {
    throw new Error("SHA-1-only package integrity is too weak for trusted acquisition.");
  }
  if (options.signal?.aborted) {
    const error = new Error("The package artifact request was cancelled.");
    error.name = "AbortError";
    throw error;
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(NPM_ARTIFACT_REQUEST_TIMEOUT_MS);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const response = await fetchImpl(url, {
    method: "GET",
    headers: { Accept: "application/octet-stream" },
    cache: "no-store",
    credentials: "omit",
    redirect: "manual",
    referrerPolicy: "no-referrer",
    signal,
  });

  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("The package registry redirected the tarball request; redirects are not permitted.");
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`The package registry returned HTTP ${response.status}; expected 200.`);
  }

  const bytes = await readBoundedBody(response);
  const verification = verifyNpmArtifactIntegrity(integrity, bytes);
  if (verification.status !== "verified") {
    throw new Error(`Package artifact integrity verification failed: ${verification.message}`);
  }
  if (verification.weak) {
    throw new Error("SHA-1-only package integrity is too weak for trusted acquisition.");
  }

  return {
    bytes,
    byteLength: bytes.byteLength,
    integrityAlgorithm: verification.algorithm!,
  };
}
