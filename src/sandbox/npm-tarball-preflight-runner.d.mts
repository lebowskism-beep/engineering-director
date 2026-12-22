export const MAX_NPM_ARTIFACT_BYTES: number;
export const MAX_NPM_TARBALL_EXPANDED_BYTES: number;
export const MAX_NPM_TARBALL_ENTRIES: number;
export const MAX_NPM_TARBALL_PATH_LENGTH: number;
export const MAX_NPM_TARBALL_PATH_DEPTH: number;
export const MAX_NPM_TARBALL_DECOMPRESSION_RATIO: number;
export const MAX_NPM_TARBALL_META_BYTES: number;
export const MAX_NPM_PACKAGE_JSON_BYTES: number;

export interface NpmTarballPreflightOptions {
  maxExpandedBytes?: number;
  maxEntries?: number;
  maxPathLength?: number;
  maxPathDepth?: number;
  maxDecompressionRatio?: number;
  maxMetaEntryBytes?: number;
}

export interface NpmTarballPreflightReport {
  packageName: string;
  packageVersion: string;
  sha256: string;
  compressedBytes: number;
  expandedBytes: number;
  expandedFileBytes: number;
  entryCount: number;
  fileCount: number;
  directoryCount: number;
  maxPathDepth: number;
}

export function inspectNpmTarball(
  compressed: Uint8Array,
  options?: NpmTarballPreflightOptions,
): Promise<NpmTarballPreflightReport>;
