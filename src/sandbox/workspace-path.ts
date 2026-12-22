import { parseRepositoryTarget } from "../security/repository-target.js";

export const MAX_WORKSPACE_FILE_BYTES = 100_000;
export const MAX_WORKSPACE_DIFF_BYTES = 220_000;

export interface WorkspaceTarget {
  repository: string;
  path: string;
}

function safeSegments(path: string): string[] {
  if (typeof path !== "string" || !path || path !== path.trim() ||
      path.length > 500 || path.startsWith("/") || path.includes("\\") ||
      /[\u0000-\u001f\u007f]/.test(path)) {
    throw new Error("Workspace file path is invalid.");
  }

  const segments = path.split("/");
  if (segments.some((segment) =>
    !segment || segment === "." || segment === ".." || segment.includes(":") ||
    segment.toLowerCase() === ".git" ||
    segment.toLowerCase() === ".engineering-director"
  )) {
    throw new Error("Workspace file path contains an invalid or reserved segment.");
  }
  return segments;
}

export function workspaceFilePath(repository: string, path: string): WorkspaceTarget {
  const target = parseRepositoryTarget(repository);
  const segments = safeSegments(path);
  return {
    repository: target.canonical,
    path: `projects/${target.owner}/${target.repository}/${segments.join("/")}`,
  };
}

export function workspaceBaselineFilePath(repository: string, path: string): WorkspaceTarget {
  const target = workspaceFilePath(repository, path);
  const projectRoot = target.path.slice(0, target.path.length - path.length);
  return {
    repository: target.repository,
    path: `${projectRoot}.engineering-director/baseline/${path}`,
  };
}

export function validateWorkspaceText(content: string): number {
  if (typeof content !== "string" || content.includes("\0")) {
    throw new Error("Workspace accepts UTF-8 text content only.");
  }
  const sizeBytes = Buffer.byteLength(content, "utf8");
  if (sizeBytes > MAX_WORKSPACE_FILE_BYTES) {
    throw new Error("Workspace text files are limited to 100 KB.");
  }
  return sizeBytes;
}
