import { create, WriteEntry } from "tar";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { loadNpmPreflightRuntimeFiles } from "./npm-preflight-runtime.js";

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with ${result.status}: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

async function makeTarball(): Promise<Uint8Array> {
  const stream = create({ gzip: true }, [
    new WriteEntry({ path: "package/", type: "Directory" }),
    new WriteEntry(
      { path: "package/package.json" },
      '{"name":"runtime-fixture","version":"1.2.3"}',
    ),
    new WriteEntry({ path: "package/index.js" }, "module.exports = true;\n"),
  ]);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

describe("portable npm preflight runtime", () => {
  it("copies the pinned tar parser and runs the exact preflight CLI without network access", async () => {
    const root = mkdtempSync(join(tmpdir(), "engineering-director-preflight-runtime-"));
    try {
      const files = await loadNpmPreflightRuntimeFiles();
      expect(files.length).toBeGreaterThan(2);
      expect(files.some((file) => file.path.endsWith("/node_modules/tar/package.json"))).toBe(true);
      expect(files.some((file) => file.path.endsWith("/npm-tarball-preflight-runner.mjs"))).toBe(true);
      expect(files.some((file) => file.path.endsWith("/npm-tarball-preflight-cli.mjs"))).toBe(true);

      for (const file of files) {
        const relativePath = relative("/vercel/sandbox/project", file.path);
        const destination = join(root, relativePath);
        mkdirSync(join(destination, ".."), { recursive: true });
        writeFileSync(destination, file.content);
      }

      const tarball = await makeTarball();
      const sha256 = await import("node:crypto").then(({ createHash }) =>
        createHash("sha256").update(tarball).digest("hex"),
      );
      const artifactDirectory = join(root, ".engineering-director", "artifacts");
      mkdirSync(artifactDirectory, { recursive: true });
      const artifactPath = join(artifactDirectory, `${sha256}.tgz`);
      writeFileSync(artifactPath, tarball);

      const cliPath = join(root, ".engineering-director", "preflight", "npm-tarball-preflight-cli.mjs");
      const output = run("node", [cliPath, artifactPath], root);
      const report = JSON.parse(output);
      expect(report).toMatchObject({
        packageName: "runtime-fixture",
        packageVersion: "1.2.3",
        sha256,
        compressedBytes: tarball.byteLength,
      });
      expect(existsSync(artifactPath)).toBe(true);
      expect(readFileSync(artifactPath)).toEqual(Buffer.from(tarball));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
