import { describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import {
  createDraftPullRequestFromWorkspace,
  MAX_GITHUB_PUBLISH_BYTES,
  type GitHubAppOptions,
} from "./github-app.js";

async function testOptions(fetchImpl: typeof fetch): Promise<GitHubAppOptions> {
  const pair = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return {
    appId: "12345",
    privateKey: pair.privateKey,
    fetchImpl,
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const baseSha = "a".repeat(40);
const targetSha = "b".repeat(40);
const treeSha = "c".repeat(40);
const commitSha = "d".repeat(40);

function createFetchMock() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith("/repos/acme/widget/installation")) return jsonResponse({ id: 77 });
    if (url.endsWith("/app/installations/77/access_tokens")) {
      return jsonResponse({
        token: "installation-token",
        expires_at: "2026-12-25T17:00:00Z",
        permissions: { contents: "write", pull_requests: "write", metadata: "read" },
      });
    }
    if (url.endsWith("/repos/acme/widget")) return jsonResponse({ default_branch: "main" });
    if (url.endsWith("/repos/acme/widget/branches/main")) return jsonResponse({ commit: { sha: targetSha } });
    if (url.includes("/git/ref/heads/")) return jsonResponse({ message: "Not Found" }, 404);
    if (url.endsWith("/repos/acme/widget/compare/" + baseSha + "..." + targetSha)) return jsonResponse({ status: "ahead" });
    if (url.endsWith("/repos/acme/widget/git/commits/" + baseSha)) return jsonResponse({ tree: { sha: treeSha } });
    if (url.endsWith("/repos/acme/widget/git/trees")) return jsonResponse({ sha: "e".repeat(40) });
    if (url.endsWith("/repos/acme/widget/git/commits")) return jsonResponse({ sha: commitSha });
    if (url.endsWith("/repos/acme/widget/git/refs")) return jsonResponse({ ref: "refs/heads/autodev/test-branch" }, 201);
    if (url.endsWith("/repos/acme/widget/pulls")) {
      return jsonResponse({
        number: 42,
        html_url: "https://github.com/acme/widget/pull/42",
        draft: true,
      }, 201);
    }
    throw new Error("Unexpected URL: " + url);
  });
  return { fetchImpl, calls };
}

describe("GitHub App publishing adapter", () => {
  it("creates a repository-scoped installation token and opens a draft PR from an immutable source commit", async () => {
    const setup = createFetchMock();
    const options = await testOptions(setup.fetchImpl);
    const result = await createDraftPullRequestFromWorkspace({
      repository: "acme/widget",
      baseCommitSha: baseSha,
      branchName: "autodev/test-branch",
      commitMessage: "feat: publish workspace changes",
      pullRequestTitle: "feat: generated implementation",
      pullRequestBody: "Implements the requested change.",
      files: [{ path: "src/index.ts", content: "export const value = 42;\n" }],
    }, options);

    expect(result).toMatchObject({
      repository: "acme/widget",
      branchName: "autodev/test-branch",
      commitSha,
      baseBranch: "main",
      pullRequestNumber: 42,
      pullRequestUrl: "https://github.com/acme/widget/pull/42",
      draft: true,
      filesPublished: 1,
    });
    const tokenRequest = setup.calls.find((call) => call.url.endsWith("/app/installations/77/access_tokens"));
    expect(tokenRequest).toBeDefined();
    expect(JSON.parse(String(tokenRequest?.init.body))).toMatchObject({
      repositories: ["widget"],
      permissions: { contents: "write", pull_requests: "write" },
    });
    const treeRequest = setup.calls.find((call) => call.url.endsWith("/repos/acme/widget/git/trees"));
    expect(JSON.parse(String(treeRequest?.init.body))).toMatchObject({
      base_tree: treeSha,
      tree: [{ path: "src/index.ts", mode: "100644", type: "blob", content: "export const value = 42;\n" }],
    });
    const prRequest = setup.calls.find((call) => call.url.endsWith("/repos/acme/widget/pulls"));
    expect(JSON.parse(String(prRequest?.init.body))).toMatchObject({
      head: "autodev/test-branch",
      base: "main",
      draft: true,
      maintainer_can_modify: false,
    });
    expect(setup.calls.every((call) => call.init.redirect === "error")).toBe(true);
  });

  it("rejects a source commit that is not an ancestor of the default branch", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/widget/installation")) return jsonResponse({ id: 77 });
      if (url.endsWith("/app/installations/77/access_tokens")) {
        return jsonResponse({ token: "installation-token", permissions: { contents: "write", pull_requests: "write" } });
      }
      if (url.endsWith("/repos/acme/widget")) return jsonResponse({ default_branch: "main" });
      if (url.endsWith("/repos/acme/widget/branches/main")) return jsonResponse({ commit: { sha: targetSha } });
      if (url.includes("/compare/")) return jsonResponse({ status: "diverged" });
      throw new Error("Unexpected URL: " + url);
    });
    const options = await testOptions(fetchImpl);
    await expect(createDraftPullRequestFromWorkspace({
      repository: "acme/widget",
      baseCommitSha: baseSha,
      branchName: "autodev/test-branch",
      commitMessage: "feat: change",
      pullRequestTitle: "feat: change",
      pullRequestBody: "",
      files: [{ path: "index.ts", content: "export {};\n" }],
    }, options)).rejects.toThrow("not an ancestor");
  });

  it("rejects invalid branch names, unsafe paths, and oversized snapshots before making requests", async () => {
    const setup = createFetchMock();
    const options = await testOptions(setup.fetchImpl);
    const common = {
      repository: "acme/widget",
      baseCommitSha: baseSha,
      commitMessage: "feat: change",
      pullRequestTitle: "feat: change",
      pullRequestBody: "",
      files: [{ path: "index.ts", content: "export {};\n" }],
    };
    await expect(createDraftPullRequestFromWorkspace({ ...common, branchName: "main" }, options))
      .rejects.toThrow("autodev");
    await expect(createDraftPullRequestFromWorkspace({
      ...common,
      branchName: "autodev/test-branch",
      files: [{ path: "../secret", content: "no" }],
    }, options)).rejects.toThrow("unsafe");
    await expect(createDraftPullRequestFromWorkspace({
      ...common,
      branchName: "autodev/test-branch",
      files: [{ path: "large.txt", content: "x".repeat(MAX_GITHUB_PUBLISH_BYTES + 1) }],
    }, options)).rejects.toThrow("10 MB");
    expect(setup.fetchImpl).not.toHaveBeenCalled();
  });

  it("reuses an exact matching branch and finds its existing draft PR on retry", async () => {
    const existingSha = "f".repeat(40);
    const expectedTreeSha = "e".repeat(40);
    const fetchImpl = vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/widget/installation")) return jsonResponse({ id: 77 });
      if (url.endsWith("/app/installations/77/access_tokens")) {
        return jsonResponse({ token: "installation-token", permissions: { contents: "write", pull_requests: "write" } });
      }
      if (url.endsWith("/repos/acme/widget")) return jsonResponse({ default_branch: "main" });
      if (url.endsWith("/repos/acme/widget/branches/main")) return jsonResponse({ commit: { sha: targetSha } });
      if (url.endsWith("/repos/acme/widget/compare/" + baseSha + "..." + targetSha)) return jsonResponse({ status: "ahead" });
      if (url.endsWith("/repos/acme/widget/git/commits/" + baseSha)) return jsonResponse({ tree: { sha: treeSha } });
      if (url.endsWith("/repos/acme/widget/git/trees")) return jsonResponse({ sha: expectedTreeSha });
      if (url.includes("/git/ref/heads/autodev%2Ftest-branch")) {
        return jsonResponse({ object: { sha: existingSha } });
      }
      if (url.endsWith("/repos/acme/widget/git/commits/" + existingSha)) {
        return jsonResponse({
          message: "feat: publish workspace changes",
          tree: { sha: expectedTreeSha },
          parents: [{ sha: baseSha }],
        });
      }
      if (url.endsWith("/repos/acme/widget/pulls") && init.method === "POST") {
        return jsonResponse({ message: "A pull request already exists" }, 422);
      }
      if (url.includes("/repos/acme/widget/pulls?")) {
        return jsonResponse([{
          number: 42,
          html_url: "https://github.com/acme/widget/pull/42",
          draft: true,
        }]);
      }
      throw new Error("Unexpected URL: " + url);
    });
    const options = await testOptions(fetchImpl);
    const result = await createDraftPullRequestFromWorkspace({
      repository: "acme/widget",
      baseCommitSha: baseSha,
      branchName: "autodev/test-branch",
      commitMessage: "feat: publish workspace changes",
      pullRequestTitle: "feat: generated implementation",
      pullRequestBody: "Implements the requested change.",
      files: [{ path: "src/index.ts", content: "export const value = 42;\\n" }],
    }, options);
    expect(result.pullRequestNumber).toBe(42);
    expect(result.commitSha).toBe(existingSha);
    expect(fetchImpl.mock.calls.some(([url, init]) =>
      String(url).endsWith("/repos/acme/widget/git/refs") && init?.method === "POST"
    )).toBe(false);
  });

  it("fails closed when the App installation does not grant both write permissions", async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith("/repos/acme/widget/installation")) return jsonResponse({ id: 77 });
      if (url.endsWith("/app/installations/77/access_tokens")) {
        return jsonResponse({ token: "token", permissions: { contents: "write", pull_requests: "read" } });
      }
      throw new Error("Unexpected URL: " + url);
    });
    const options = await testOptions(fetchImpl);
    await expect(createDraftPullRequestFromWorkspace({
      repository: "acme/widget",
      baseCommitSha: baseSha,
      branchName: "autodev/test-branch",
      commitMessage: "feat: change",
      pullRequestTitle: "feat: change",
      pullRequestBody: "",
      files: [{ path: "index.ts", content: "export {};\n" }],
    }, options)).rejects.toThrow("required repository write permissions");
  });
});
