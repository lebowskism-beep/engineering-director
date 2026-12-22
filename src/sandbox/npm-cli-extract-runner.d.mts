export interface NpmCliExtractionReport {
  name: "npm";
  version: string;
  nodeEngine: string;
  cliPath: string;
  archiveSha256: string;
  compressedBytes: number;
  expandedBytes: number;
  expandedFileBytes: number;
  entryCount: number;
  fileCount: number;
  directoryCount: number;
  maxPathDepth: number;
}

export interface NpmCliExtractionInput {
  archivePath: string;
  expectedSha256: string;
  expectedVersion: string;
  expectedNodeEngine: string;
  projectRoot?: string;
  destinationPath?: string;
}

export function extractVerifiedNpmCliArchive(
  input: NpmCliExtractionInput,
): Promise<NpmCliExtractionReport>;

export const NPM_CLI_DESTINATION: string;
