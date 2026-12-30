import { createHash, timingSafeEqual } from "node:crypto";

export const MAX_NPM_ARTIFACT_BYTES = 50 * 1024 * 1024;

const DIGEST_LENGTHS = {
  sha1: 20,
  sha256: 32,
  sha384: 48,
  sha512: 64,
} as const;

const ALGORITHM_STRENGTH = {
  sha1: 1,
  sha256: 2,
  sha384: 3,
  sha512: 4,
} as const;

type IntegrityAlgorithm = keyof typeof DIGEST_LENGTHS;

export interface NpmIntegrityVerification {
  status: "verified" | "mismatch" | "missing" | "malformed" | "too-large";
  algorithm: IntegrityAlgorithm | null;
  weak: boolean;
  artifactBytes: number;
  message: string;
}

function parseIntegrity(value: string): {
  algorithm: IntegrityAlgorithm;
  digest: Buffer;
}[] | null {
  const tokens = value.trim().split(/\s+/);
  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) return null;

  const parsed: { algorithm: IntegrityAlgorithm; digest: Buffer }[] = [];
  for (const token of tokens) {
    const match = /^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})$/.exec(token);
    if (!match) return null;
    const algorithm = match[1] as IntegrityAlgorithm;
    const encodedDigest = match[2];
    const digest = Buffer.from(encodedDigest, "base64");
    if (
      digest.length !== DIGEST_LENGTHS[algorithm] ||
      digest.toString("base64") !== encodedDigest
    ) {
      return null;
    }
    parsed.push({ algorithm, digest });
  }
  return parsed;
}

/**
 * Verifies supplied artifact bytes against npm SRI metadata.
 * This function performs no network access and does not acquire artifacts.
 * The caller must enforce a streaming byte limit before buffering input.
 */
export function verifyNpmArtifactIntegrity(
  integrity: string | null | undefined,
  artifact: Uint8Array,
): NpmIntegrityVerification {
  const artifactBytes = artifact.byteLength;
  if (artifactBytes > MAX_NPM_ARTIFACT_BYTES) {
    return {
      status: "too-large",
      algorithm: null,
      weak: false,
      artifactBytes,
      message: "Artifact exceeds the 50 MiB verification limit.",
    };
  }
  if (typeof integrity !== "string" || integrity.trim().length === 0) {
    return {
      status: "missing",
      algorithm: null,
      weak: false,
      artifactBytes,
      message: "No integrity metadata was supplied.",
    };
  }

  const parsed = parseIntegrity(integrity);
  if (!parsed) {
    return {
      status: "malformed",
      algorithm: null,
      weak: false,
      artifactBytes,
      message: "Integrity metadata is malformed or uses an unsupported algorithm.",
    };
  }

  const strongest = parsed.reduce((selected, item) =>
    ALGORITHM_STRENGTH[item.algorithm] > ALGORITHM_STRENGTH[selected]
      ? item.algorithm
      : selected,
    parsed[0].algorithm,
  );
  const expectedDigests = parsed
    .filter((item) => item.algorithm === strongest)
    .map((item) => item.digest);
  const actualDigest = createHash(strongest).update(artifact).digest();
  const matches = expectedDigests.some((expected) =>
    timingSafeEqual(expected, actualDigest),
  );

  return {
    status: matches ? "verified" : "mismatch",
    algorithm: strongest,
    weak: strongest === "sha1",
    artifactBytes,
    message: matches
      ? `Artifact bytes match the strongest supplied ${strongest} integrity digest.`
      : `Artifact bytes do not match the strongest supplied ${strongest} integrity digest.`,
  };
}
