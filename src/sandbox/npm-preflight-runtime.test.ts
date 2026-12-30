import { describe, expect, it } from "vitest";
import { loadNpmPreflightRuntimeFiles } from "./npm-preflight-runtime.js";

describe("loadNpmPreflightRuntimeFiles", () => {
  it("packages only the pinned tar parser and fixed preflight/extraction scripts", async () => {
    const files = await loadNpmPreflightRuntimeFiles();
    const paths = files.map((file) => file.path);
    const totalBytes = files.reduce((total, file) => total + file.content.byteLength, 0);

    expect(paths).toContain(
      "/vercel/sandbox/project/node_modules/tar/dist/esm/index.min.js",
    );
    expect(paths).toContain(
      "/vercel/sandbox/project/.engineering-director/preflight/npm-tarball-preflight-runner.mjs",
    );
    expect(paths).toContain(
      "/vercel/sandbox/project/.engineering-director/preflight/npm-tarball-preflight-cli.mjs",
    );
    expect(paths).toContain(
      "/vercel/sandbox/project/.engineering-director/preflight/npm-cli-extract-runner.mjs",
    );
    expect(paths).toContain(
      "/vercel/sandbox/project/.engineering-director/preflight/npm-cli-extract-cli.mjs",
    );
    expect(paths.every((path) =>
      path.startsWith("/vercel/sandbox/project/node_modules/tar/") ||
      path.startsWith("/vercel/sandbox/project/.engineering-director/preflight/")
    )).toBe(true);
    expect(new Set(paths).size).toBe(paths.length);
    expect(files.length).toBeLessThanOrEqual(505);
    expect(totalBytes).toBeLessThanOrEqual(5 * 1024 * 1024);
  });
});
