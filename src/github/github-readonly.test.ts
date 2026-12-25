import { describe, expect, it, vi } from "vitest";
import {
  inspectRepository,
  listRepositoryFiles,
  readRepositoryFile,
  readRepositoryFiles,
  type GitHubReadOptions,
} from "./github-readonly.js";

function mockFetch(payload: unknown, status = 200, headers?: HeadersInit) {
  return vi.fn<typeof fetch>(async () => new Response(JSON.stringify(payload), { status, headers }));
}

const options = (fetchImpl: typeof fetch): GitHubReadOptions => ({
  token: "test-read-token",
  fetchImpl,
});

describe("read-only GitHub adapter", () => {
  it("inspects repository metadata without authentication for public repositories", async () => {
    const fetchImpl = mockFetch({
      full_name: "acme/app",
      html_url: "https://github.com/acme/app",
      description: "Example",
      visibility: "public",
      private: false,
      archived: false,
      default_branch: "main",
      language: "TypeScript",
      updated_at: "2026-12-22T00:00:00Z",
    });
    const result = await inspectRepository("acme/app", { fetchImpl });
    expect(result.defaultBranch).toBe("main");
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
    expect(headers.has("authorization")).toBe(false);
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe("GET");
  });

  it("inspects repository metadata using GET and an optional bearer token", async () => {
    const fetchImpl = mockFetch({
      full_name: "acme/app",
      html_url: "https://github.com/acme/app",
      description: "Example",
      visibility: "private",
      private: true,
      archived: false,
      default_branch: "main",
      language: "TypeScript",
      updated_at: "2026-12-22T00:00:00Z",
    });
    const result = await inspectRepository("acme/app", options(fetchImpl));
    expect(result.defaultBranch).toBe("main");
    expect(result.primaryLanguage).toBe("TypeScript");
    expect(fetchImpl.mock.calls[0]?.[1]?.method).toBe("GET");
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get("authorization"))
      .toBe("Bearer test-read-token");
    expect(fetchImpl.mock.calls[0]?.[1]?.redirect).toBe("error");
  });

  it("rejects non-GitHub repository targets before making a request", async () => {
    const fetchImpl = mockFetch({});
    await expect(inspectRepository("https://evil.example/acme/app", options(fetchImpl))).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("lists directory entries and marks truncated results", async () => {
    const payload = Array.from({ length: 101 }, (_, index) => ({
      name: `file-${index}.ts`,
      path: `src/file-${index}.ts`,
      type: "file",
      size: 12,
      html_url: "https://github.com/acme/app",
    }));
    const result = await listRepositoryFiles("acme/app", "src", "main", options(mockFetch(payload)));
    expect(result.entries).toHaveLength(100);
    expect(result.truncated).toBe(true);
  });

  it("rejects traversal paths without making a request", async () => {
    const fetchImpl = mockFetch([]);
    await expect(listRepositoryFiles("acme/app", "../secrets", undefined, options(fetchImpl))).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects a file when a directory listing was requested", async () => {
    await expect(listRepositoryFiles("acme/app", "README.md", undefined,
      options(mockFetch({ type: "file" })))).rejects.toThrow("not a directory");
  });

  it("reads UTF-8 file contents from GitHub's base64 response", async () => {
    const content = "export const answer = 42;\n";
    const result = await readRepositoryFile("acme/app", "src/index.ts", "main",
      options(mockFetch({ type: "file", encoding: "base64", content: Buffer.from(content).toString("base64"), path: "src/index.ts" })));
    expect(result.content).toBe(content);
    expect(result.sizeBytes).toBe(Buffer.byteLength(content));
  });

  it("caches repeated reads only for immutable commit refs and scopes cache by credential", async () => {
    const content = "export const cached = true;\n";
    const fetchImpl = mockFetch({
      type: "file",
      encoding: "base64",
      path: "src/cached.ts",
      content: Buffer.from(content).toString("base64"),
    });
    const commit = "abcdef0123456789abcdef0123456789abcdef01";
    await readRepositoryFile("acme/cache-app", "src/cached.ts", commit, options(fetchImpl));
    await readRepositoryFile("acme/cache-app", "src/cached.ts", commit, options(fetchImpl));
    expect(fetchImpl).toHaveBeenCalledOnce();

    await readRepositoryFile("acme/cache-app", "src/cached.ts", "main", options(fetchImpl));
    await readRepositoryFile("acme/cache-app", "src/cached.ts", "main", options(fetchImpl));
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    await readRepositoryFile("acme/cache-app", "src/cached.ts", commit, { token: "different-read-token", fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(4);

    await readRepositoryFile("acme/cache-app", "src/cached.ts", commit, {
      ...options(fetchImpl),
      cacheScope: "tenant-two/workspace-two/session-two",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(5);
  });
  it("reads a bounded ordered batch at one immutable ref and reports omitted files", async () => {
    const contents = new Map([
      ["src/first.ts", "a".repeat(30 * 1024)],
      ["src/second.ts", "b".repeat(20 * 1024)],
      ["src/third.ts", "ok"],
    ]);
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = new URL(String(input));
      const path = decodeURIComponent(url.pathname.split("/contents/")[1] ?? "");
      const content = contents.get(path);
      if (content === undefined) return new Response("not found", { status: 404 });
      return Response.json({
        type: "file",
        encoding: "base64",
        path,
        content: Buffer.from(content).toString("base64"),
      });
    });
    const result = await readRepositoryFiles(
      "acme/app",
      ["src/first.ts", "src/second.ts", "src/third.ts"],
      "0123456789abcdef0123456789abcdef01234567",
      options(fetchImpl),
    );
    expect(result.ref).toBe("0123456789abcdef0123456789abcdef01234567");
    expect(result.files[0]).toMatchObject({ path: "src/first.ts", content: "a".repeat(30 * 1024) });
    expect(result.files[1]).toMatchObject({ path: "src/second.ts", omittedReason: "aggregate_budget_exceeded" });
    expect(result.files[2]).toMatchObject({ path: "src/third.ts", content: "ok" });
    expect(result.includedBytes).toBe(30 * 1024 + 2);
    expect(result.estimatedTokens).toBe(Math.ceil(result.includedBytes / 4));
    expect(result.truncated).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls.every(([url]) => String(url).includes("ref=0123456789abcdef0123456789abcdef01234567"))).toBe(true);
  });

  it("rejects duplicate paths and batches larger than eight before fetching", async () => {
    const fetchImpl = mockFetch({});
    await expect(readRepositoryFiles("acme/app", ["README.md", "README.md"], undefined, options(fetchImpl)))
      .rejects.toThrow("unique");
    await expect(readRepositoryFiles("acme/app", Array.from({ length: 9 }, (_, i) => `file-${i}.ts`), undefined, options(fetchImpl)))
      .rejects.toThrow("between 1 and 8");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("rejects files over the 100 KB limit", async () => {
    const content = Buffer.alloc(100_001, 65).toString("base64");
    await expect(readRepositoryFile("acme/app", "large.txt", undefined,
      options(mockFetch({ type: "file", encoding: "base64", content })))).rejects.toThrow("100 KB");
  });

  it("rejects malformed base64 and invalid UTF-8 file content", async () => {
    await expect(readRepositoryFile("acme/app", "bad.txt", undefined,
      options(mockFetch({ type: "file", encoding: "base64", content: "%%%" })))).rejects.toThrow("base64");
    await expect(readRepositoryFile("acme/app", "bad.txt", undefined,
      options(mockFetch({ type: "file", encoding: "base64", content: Buffer.from([0xff]).toString("base64") })))).rejects.toThrow("UTF-8");
  });

  it("rejects responses larger than 1 MB while streaming", async () => {
    const large = new Response(JSON.stringify({ description: "x".repeat(1_000_001) }));
    const fetchImpl = vi.fn<typeof fetch>(async () => large);
    await expect(inspectRepository("acme/app", options(fetchImpl))).rejects.toThrow("1 MB");
  });

  it("sends a bearer token when one is configured", async () => {
    const fetchImpl = mockFetch({ full_name: "acme/app", default_branch: "main" });
    await inspectRepository("acme/app", { token: "optional-token", fetchImpl });
    expect(new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get("authorization"))
      .toBe("Bearer optional-token");
  });

  it("distinguishes permission failures from primary and secondary GitHub rate limits", async () => {
    await expect(inspectRepository("acme/app", options(mockFetch({ message: "secret detail" }, 401))))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "permission_denied" });
    await expect(inspectRepository("acme/app", options(mockFetch({ message: "secret detail" }, 403))))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "permission_denied" });
    await expect(inspectRepository("acme/app", options(mockFetch({ message: "secret detail" }, 403, {
      "x-ratelimit-remaining": "0",
      "x-ratelimit-reset": "1798156800",
    }))))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "rate_limited" });
    await expect(inspectRepository("acme/app", options(mockFetch({ message: "secret detail" }, 403, {
      "retry-after": "60",
    }))))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "rate_limited" });
    await expect(inspectRepository("acme/app", options(mockFetch({ message: "secret detail" }, 429))))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "rate_limited" });
    await expect(inspectRepository("acme/app", options(mockFetch({ message: "secret detail" }, 404))))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "not_found" });

    const networkFailure = vi.fn<typeof fetch>(async () => {
      throw new TypeError("private network detail");
    });
    await expect(inspectRepository("acme/app", options(networkFailure)))
      .rejects.toMatchObject({ name: "GitHubReadError", code: "network_failure" });
  });
});
