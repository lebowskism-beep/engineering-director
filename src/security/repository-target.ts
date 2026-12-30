export interface RepositoryTarget {
  owner: string;
  repository: string;
  canonical: string;
}

const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

export function parseRepositoryTarget(input: string): RepositoryTarget {
  const value = input.trim();
  if (!value) throw new Error("Repository target is required.");
  let path = value;

  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try { url = new URL(value); }
    catch { throw new Error("Repository URL is invalid."); }

    if (url.protocol !== "https:" || url.hostname.toLowerCase() !== "github.com") {
      throw new Error("Only HTTPS URLs on github.com are accepted.");
    }
    if (url.search || url.hash || url.username || url.password || url.port) {
      throw new Error("Repository URL must not contain credentials, query, fragment, or port.");
    }
    path = url.pathname.replace(/^\/+|\/+$/g, "");
  }

  path = path.replace(/\.git$/i, "");
  const parts = path.split("/");
  if (parts.length !== 2) throw new Error("Repository target must be owner/repository.");

  const [owner, repository] = parts;
  if (!OWNER_PATTERN.test(owner) || !REPOSITORY_PATTERN.test(repository) ||
      repository === "." || repository === "..") {
    throw new Error("Repository owner or name contains invalid characters.");
  }
  return { owner, repository, canonical: `${owner}/${repository}` };
}
