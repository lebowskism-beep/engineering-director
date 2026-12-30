export interface WorkspaceProvenanceRecord {
  repository: string;
  path: string;
  hasBaseline: boolean;
  baselineCommitSha?: string;
}

/**
 * Ensures a transferred workspace is one repository snapshot. New files may
 * have no baseline; every existing file must have a trusted baseline from the
 * same immutable commit.
 */
export function validateWorkspaceProvenance(
  repository: string,
  commitSha: string,
  records: WorkspaceProvenanceRecord[],
): string | undefined {
  const normalizedCommit = commitSha.toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(normalizedCommit)) {
    return "The selected workspace commit SHA is invalid.";
  }

  const seen = new Set<string>();
  for (const record of records) {
    if (
      record.repository !== repository ||
      typeof record.path !== "string" ||
      record.path.length === 0 ||
      typeof record.hasBaseline !== "boolean" ||
      seen.has(record.path)
    ) {
      return "A registered workspace file has inconsistent repository or path provenance.";
    }
    seen.add(record.path);

    if (!record.hasBaseline) {
      if (record.baselineCommitSha !== undefined) {
        return "A new workspace file unexpectedly contains baseline commit metadata.";
      }
      continue;
    }

    if (
      typeof record.baselineCommitSha !== "string" ||
      !/^[a-f0-9]{40}$/i.test(record.baselineCommitSha)
    ) {
      return "A workspace file is missing valid trusted baseline commit metadata.";
    }
    if (record.baselineCommitSha.toLowerCase() !== normalizedCommit) {
      return "The workspace mixes files staged from different immutable commits.";
    }
  }
  return undefined;
}
