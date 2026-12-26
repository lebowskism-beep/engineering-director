import { createPrivateKey } from "node:crypto";
import { SignJWT } from "jose";
import { parseRepositoryTarget } from "../security/repository-target.js";

const API_ROOT = "https://api.github.com";
const MAX_RESPONSE_BYTES = 1_000_000;
export const MAX_GITHUB_PUBLISH_BYTES = 10_000_000;
export const MAX_GITHUB_PUBLISH_FILES = 400;

export interface GitHubAppOptions {
  appId?: string;
  privateKey?: string;
  fetchImpl?: typeof fetch;
}

export interface GitHubPublishFile {
  path: string;
  content: string;
}

export interface DraftPullRequestInput {
  repository: string;
  baseCommitSha: string;
  branchName: string;
  commitMessage: string;
  pullRequestTitle: string;
  pullRequestBody: string;
  files: GitHubPublishFile[];
}

export interface DraftPullRequestResult {
  repository: string;
  branchName: string;
  commitSha: string;
  baseBranch: string;
  pullRequestNumber: number;
  pullRequestUrl: string;
  draft: true;
  filesPublished: number;
  bytesPublished: number;
}

interface GitHubApiResponse {
  [key: string]: unknown;
}

function configuration(options: GitHubAppOptions): {
  appId: string;
  privateKey: string;
  fetchImpl: typeof fetch;
} {
  const appId = (options.appId ?? process.env.GITHUB_APP_ID ?? "").trim();
  const privateKey = (options.privateKey ?? process.env.GITHUB_APP_PRIVATE_KEY ?? "")
    .replace(/\\n/g, "\n")
    .trim();
  if (!/^[0-9]{1,20}$/.test(appId) || !privateKey.includes("BEGIN") || !privateKey.includes("PRIVATE KEY")) {
    throw new Error("GitHub App publishing is not configured. Set server-only GITHUB_APP_ID and GITHUB_APP_PRIVATE_KEY values.");
  }
  return { appId, privateKey, fetchImpl: options.fetchImpl ?? fetch };
}

function apiUrl(path: string): string {
  return API_ROOT + path;
}

async function readResponse(response: Response): Promise<unknown> {
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > MAX_RESPONSE_BYTES) {
    throw new Error("GitHub returned a response larger than the 1 MB API limit.");
  }
  if (!response.body) return {};
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const item = await reader.read();
    if (item.done) break;
    total += item.value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error("GitHub returned a response larger than the 1 MB API limit.");
    }
    chunks.push(item.value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error("GitHub returned an invalid API response.");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("GitHub returned an unexpected API response.");
  }
  return parsed;
}

async function requestJson<T = GitHubApiResponse>(
  fetchImpl: typeof fetch,
  token: string,
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  let response: Response;
  try {
    response = await fetchImpl(apiUrl(path), {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
    });
  } catch {
    throw new Error("The GitHub API request could not be completed.");
  }
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      throw new Error("GitHub denied the operation. Check the App installation and repository permissions.");
    }
    if (response.status === 404) {
      throw new Error("The GitHub repository, branch, or installation was not found.");
    }
    if (response.status === 409 || response.status === 422) {
      throw new Error("GitHub rejected the requested repository change (HTTP " + response.status + ").");
    }
    if (response.status === 429) {
      throw new Error("GitHub rate-limited the operation. Retry after the rate limit resets.");
    }
    throw new Error("GitHub API operation failed with HTTP " + response.status + ".");
  }
  return await readResponse(response) as T;
}

async function createAppJwt(appId: string, privateKey: string): Promise<string> {
  let key: ReturnType<typeof createPrivateKey>;
  try {
    key = createPrivateKey(privateKey);
  } catch {
    throw new Error("The configured GitHub App private key is not a valid RSA PEM key.");
  }
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(appId)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 8 * 60)
    .sign(key);
}

async function installationToken(
  repository: string,
  options: GitHubAppOptions,
): Promise<{ token: string; fetchImpl: typeof fetch }> {
  const target = parseRepositoryTarget(repository);
  const config = configuration(options);
  const appJwt = await createAppJwt(config.appId, config.privateKey);
  const appHeaders = {
    Accept: "application/vnd.github+json",
    Authorization: "Bearer " + appJwt,
    "X-GitHub-Api-Version": "2022-11-28",
  };

  let installationResponse: Response;
  try {
    installationResponse = await config.fetchImpl(
      apiUrl("/repos/" + encodeURIComponent(target.owner) + "/" + encodeURIComponent(target.repository) + "/installation"),
      { method: "GET", headers: appHeaders, redirect: "error" },
    );
  } catch {
    throw new Error("Could not verify that the GitHub App is installed on the selected repository.");
  }
  if (!installationResponse.ok) {
    throw new Error("The GitHub App is not installed on the selected repository, or its installation cannot be read.");
  }
  const installation = await readResponse(installationResponse) as GitHubApiResponse;
  const installationId = installation.id;
  if (!Number.isSafeInteger(installationId) || Number(installationId) <= 0) {
    throw new Error("GitHub returned an invalid App installation identifier.");
  }

  let tokenResponse: Response;
  try {
    tokenResponse = await config.fetchImpl(
      apiUrl("/app/installations/" + installationId + "/access_tokens"),
      {
        method: "POST",
        headers: { ...appHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({
          repositories: [target.repository],
          permissions: { contents: "write", pull_requests: "write" },
        }),
        redirect: "error",
      },
    );
  } catch {
    throw new Error("Could not create a repository-scoped GitHub App installation token.");
  }
  if (!tokenResponse.ok) {
    throw new Error("GitHub refused the requested repository-scoped App token. Confirm contents:write and pull_requests:write permissions.");
  }
  const tokenData = await readResponse(tokenResponse) as GitHubApiResponse;
  if (typeof tokenData.token !== "string" || !tokenData.token.trim()) {
    throw new Error("GitHub did not return an installation token.");
  }
  const permissions = tokenData.permissions;
  if (
    !permissions ||
    typeof permissions !== "object" ||
    (permissions as Record<string, unknown>).contents !== "write" ||
    (permissions as Record<string, unknown>).pull_requests !== "write"
  ) {
    throw new Error("The GitHub App installation token does not have the required repository write permissions.");
  }
  return { token: tokenData.token, fetchImpl: config.fetchImpl };
}

function validatePublishInput(input: DraftPullRequestInput): {
  repository: string;
  owner: string;
  name: string;
  bytes: number;
} {
  const target = parseRepositoryTarget(input.repository);
  if (!/^[a-f0-9]{40}$/i.test(input.baseCommitSha)) {
    throw new Error("Publishing requires a full immutable 40-character source commit SHA.");
  }
  if (!/^autodev\/[a-z0-9][a-z0-9-]{5,60}$/.test(input.branchName)) {
    throw new Error("The publishing branch must use the safe autodev/<slug> format.");
  }
  if (
    !input.commitMessage.trim() || input.commitMessage.length > 200 ||
    !input.pullRequestTitle.trim() || input.pullRequestTitle.length > 200 ||
    input.pullRequestBody.length > 10_000
  ) {
    throw new Error("The commit message or pull request description is invalid or too long.");
  }
  if (!Array.isArray(input.files) || input.files.length < 1 || input.files.length > MAX_GITHUB_PUBLISH_FILES) {
    throw new Error("Publishing requires between 1 and " + MAX_GITHUB_PUBLISH_FILES + " registered workspace files.");
  }
  const seen = new Set<string>();
  let bytes = 0;
  for (const file of input.files) {
    if (!file || typeof file.path !== "string" || typeof file.content !== "string") {
      throw new Error("The workspace snapshot contains an invalid file.");
    }
    if (
      !file.path || file.path.length > 500 || file.path.startsWith("/") ||
      file.path.includes("\\") || /[\u0000-\u001f\u007f]/.test(file.path) ||
      file.path.split("/").some((segment) =>
        !segment || segment === "." || segment === ".." || segment.includes(":") ||
        [".git", ".engineering-director"].includes(segment.toLowerCase())
      )
    ) {
      throw new Error("The workspace snapshot contains an unsafe repository path.");
    }
    if (seen.has(file.path)) throw new Error("The workspace snapshot contains duplicate file paths.");
    seen.add(file.path);
    if (file.content.includes("\0")) throw new Error("GitHub publishing accepts UTF-8 text files only.");
    bytes += Buffer.byteLength(file.content, "utf8");
    if (bytes > MAX_GITHUB_PUBLISH_BYTES) {
      throw new Error("The workspace snapshot exceeds the 10 MB GitHub publishing limit.");
    }
  }
  return { repository: target.canonical, owner: target.owner, name: target.repository, bytes };
}

export async function createDraftPullRequestFromWorkspace(
  input: DraftPullRequestInput,
  options: GitHubAppOptions = {},
): Promise<DraftPullRequestResult> {
  const validated = validatePublishInput(input);
  const { token, fetchImpl } = await installationToken(validated.repository, options);
  const repositoryPath = "/repos/" + encodeURIComponent(validated.owner) + "/" + encodeURIComponent(validated.name);

  const repositoryData = await requestJson(fetchImpl, token, repositoryPath);
  const baseBranch = repositoryData.default_branch;
  if (typeof baseBranch !== "string" || !baseBranch.trim()) {
    throw new Error("GitHub repository metadata is missing its default branch.");
  }
  const branchData = await requestJson(
    fetchImpl,
    token,
    repositoryPath + "/branches/" + encodeURIComponent(baseBranch),
  );
  const targetSha = (branchData.commit as Record<string, unknown> | undefined)?.sha;
  if (typeof targetSha !== "string" || !/^[a-f0-9]{40}$/i.test(targetSha)) {
    throw new Error("GitHub did not return a valid default-branch commit.");
  }

  const comparison = await requestJson(
    fetchImpl,
    token,
    repositoryPath + "/compare/" + input.baseCommitSha.toLowerCase() + "..." + targetSha,
  );
  if (comparison.status !== "ahead" && comparison.status !== "identical") {
    throw new Error("The workspace source commit is not an ancestor of the repository default branch. Refresh the workspace from the current base before publishing.");
  }

  const baseCommit = await requestJson(
    fetchImpl,
    token,
    repositoryPath + "/git/commits/" + input.baseCommitSha.toLowerCase(),
  );
  const baseTreeSha = (baseCommit.tree as Record<string, unknown> | undefined)?.sha;
  if (typeof baseTreeSha !== "string" || !/^[a-f0-9]{40}$/i.test(baseTreeSha)) {
    throw new Error("GitHub did not return the source commit's root tree.");
  }

  const tree = await requestJson(fetchImpl, token, repositoryPath + "/git/trees", "POST", {
    base_tree: baseTreeSha,
    tree: input.files.map((file) => ({
      path: file.path,
      mode: "100644",
      type: "blob",
      content: file.content,
    })),
  });
  if (typeof tree.sha !== "string" || !/^[a-f0-9]{40}$/i.test(tree.sha)) {
    throw new Error("GitHub did not create a valid repository tree.");
  }

  const refPath = repositoryPath + "/git/ref/heads/" + encodeURIComponent(input.branchName);
  const existingRef = await requestJson(fetchImpl, token, refPath).catch((error: unknown) => {
    if (error instanceof Error && error.message.includes("was not found")) return null;
    throw error;
  });
  let branchCommitSha: string;
  let branchCreated = false;

  if (existingRef) {
    const existingSha = (existingRef.object as Record<string, unknown> | undefined)?.sha;
    if (typeof existingSha !== "string" || !/^[a-f0-9]{40}$/i.test(existingSha)) {
      throw new Error("The existing AutoDev branch has an invalid commit reference.");
    }
    const existingCommit = await requestJson(fetchImpl, token, repositoryPath + "/git/commits/" + existingSha);
    const parents = Array.isArray(existingCommit.parents) ? existingCommit.parents : [];
    const isSameTask = parents.some((parent) =>
      Boolean(parent) && typeof parent === "object" &&
      (parent as Record<string, unknown>).sha === input.baseCommitSha.toLowerCase()
    );
    const existingTreeSha = (existingCommit.tree as Record<string, unknown> | undefined)?.sha;
    if (
      !isSameTask ||
      existingCommit.message !== input.commitMessage.trim() ||
      existingTreeSha !== tree.sha
    ) {
      throw new Error("The requested AutoDev branch already exists with different work. Choose a new branch name; AutoDev will not overwrite it.");
    }
    branchCommitSha = existingSha;
  } else {
    const commit = await requestJson(fetchImpl, token, repositoryPath + "/git/commits", "POST", {
      message: input.commitMessage.trim(),
      tree: tree.sha,
      parents: [input.baseCommitSha.toLowerCase()],
    });
    if (typeof commit.sha !== "string" || !/^[a-f0-9]{40}$/i.test(commit.sha)) {
      throw new Error("GitHub did not create a valid source commit.");
    }

    try {
      await requestJson(fetchImpl, token, repositoryPath + "/git/refs", "POST", {
        ref: "refs/heads/" + input.branchName,
        sha: commit.sha,
      });
      branchCommitSha = commit.sha;
      branchCreated = true;
    } catch (error) {
      const racedRef = await requestJson(fetchImpl, token, refPath).catch(() => null);
      const racedSha = (racedRef?.object as Record<string, unknown> | undefined)?.sha;
      if (typeof racedSha !== "string" || !/^[a-f0-9]{40}$/i.test(racedSha)) throw error;
      const racedCommit = await requestJson(fetchImpl, token, repositoryPath + "/git/commits/" + racedSha);
      const racedParents = Array.isArray(racedCommit.parents) ? racedCommit.parents : [];
      const sameTask = racedParents.some((parent) =>
        Boolean(parent) && typeof parent === "object" &&
        (parent as Record<string, unknown>).sha === input.baseCommitSha.toLowerCase()
      );
      const racedTreeSha = (racedCommit.tree as Record<string, unknown> | undefined)?.sha;
      if (
        !sameTask ||
        racedCommit.message !== input.commitMessage.trim() ||
        racedTreeSha !== tree.sha
      ) {
        throw new Error("Another publish attempt created this branch with different work. AutoDev will not overwrite it.");
      }
      branchCommitSha = racedSha;
    }
  }

  const pullRequestBody = [
    input.pullRequestBody.trim(),
    "",
    "---",
    "AutoDev source commit: " + input.baseCommitSha.toLowerCase(),
    "AutoDev branch commit: " + branchCommitSha,
    "Published workspace files: " + input.files.length + " (" + validated.bytes + " bytes).",
    "",
    "This is a draft pull request. AutoDev does not merge or deploy it.",
  ].join("\n");
  let pullRequest: GitHubApiResponse;
  try {
    pullRequest = await requestJson(fetchImpl, token, repositoryPath + "/pulls", "POST", {
      title: input.pullRequestTitle.trim(),
      head: input.branchName,
      base: baseBranch,
      body: pullRequestBody,
      draft: true,
      maintainer_can_modify: false,
    });
  } catch (error) {
    const query = new URLSearchParams({
      state: "open",
      head: validated.owner + ":" + input.branchName,
      base: baseBranch,
    });
    const existing = await requestJson<GitHubApiResponse[]>(fetchImpl, token, repositoryPath + "/pulls?" + query.toString()).catch(() => null);
    const match = Array.isArray(existing) ? existing[0] : undefined;
    if (!match) {
      if (branchCreated) {
        throw new Error("The AutoDev branch was created, but GitHub did not open the draft pull request. The branch is safe and can be reused; retry with the same branch name.");
      }
      throw error;
    }
    pullRequest = match;
  }

  if (
    !Number.isSafeInteger(pullRequest.number) ||
    typeof pullRequest.html_url !== "string" ||
    pullRequest.draft !== true
  ) {
    throw new Error("GitHub returned an unexpected draft pull request response.");
  }
  return {
    repository: validated.repository,
    branchName: input.branchName,
    commitSha: branchCommitSha,
    baseBranch,
    pullRequestNumber: Number(pullRequest.number),
    pullRequestUrl: pullRequest.html_url,
    draft: true,
    filesPublished: input.files.length,
    bytesPublished: validated.bytes,
  };
}
