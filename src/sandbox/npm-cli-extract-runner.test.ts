import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { create } from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { extractVerifiedNpmCliArchive } from "./npm-cli-extract-runner.mjs";

const version = "10.8.2";
const nodeEngine = "^18.17.0 || >=20.5.0";
const temporaryDirectories: string[] = [];

async function makeArchive(options: {
  includeCli?: boolean;
  wrongName?: boolean;
  wrongVersion?: string;
  wrongEngine?: string;
  extraFiles?: Record<string, string>;
  symlinkPath?: string;
  compressionBomb?: boolean;
} = {}) {
  const root = await mkdtemp(join(tmpdir(), "npm-cli-extract-test-"));
  temporaryDirectories.push(root);
  const projectRoot = join(root, "project");
  const artifactDirectory = join(projectRoot, ".engineering-director", "artifacts");
  const sourceRoot = join(root, "source");
  const packageRoot = join(sourceRoot, "package");
  await mkdir(artifactDirectory, { recursive: true });
  await mkdir(join(packageRoot, "bin"), { recursive: true });

  await writeFile(join(packageRoot, "package.json"), JSON.stringify({
    name: options.wrongName ? "not-npm" : "npm",
    version: options.wrongVersion ?? version,
    engines: { node: options.wrongEngine ?? nodeEngine },
    bin: { npm: "bin/npm-cli.js" },
  }));
  if (options.includeCli !== false) {
    await writeFile(join(packageRoot, "bin", "npm-cli.js"), "process.stdout.write('10.8.2');\n");
  }
  for (const [path, content] of Object.entries(options.extraFiles ?? {})) {
    const target = join(packageRoot, path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content);
  }
  if (options.symlinkPath) {
    await symlink("../outside", join(packageRoot, options.symlinkPath));
  }
  if (options.compressionBomb) {
    await writeFile(join(packageRoot, "zeros.bin"), Buffer.alloc(2 * 1024 * 1024));
  }

  const temporaryArchive = join(root, "npm-cli.tgz");
  await create({ file: temporaryArchive, gzip: true, cwd: sourceRoot }, ["package"]);
  const bytes = await readFile(temporaryArchive);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const archivePath = join(artifactDirectory, `${sha256}.tgz`);
  await writeFile(archivePath, bytes);
  return { root, projectRoot, archivePath, sha256, bytes };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ));
});

describe("extractVerifiedNpmCliArchive", () => {
  it("extracts only regular files under a fresh directory and verifies npm identity", async () => {
    const fixture = await makeArchive();
    const destinationPath = join(fixture.root, "isolated-npm-cli");
    const result = await extractVerifiedNpmCliArchive({
      archivePath: fixture.archivePath,
      expectedSha256: fixture.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: fixture.projectRoot,
      destinationPath,
    });

    expect(result).toMatchObject({
      name: "npm",
      version,
      nodeEngine,
      archiveSha256: fixture.sha256,
      compressedBytes: fixture.bytes.byteLength,
    });
    expect(await readFile(result.cliPath, "utf8")).toContain("10.8.2");
    expect(result.cliPath).toBe(join(destinationPath, "bin", "npm-cli.js"));
  });

  it("rejects a digest mismatch before extraction", async () => {
    const fixture = await makeArchive();
    const wrongSha256 = "a".repeat(64);
    const wrongArchivePath = join(dirname(fixture.archivePath), `${wrongSha256}.tgz`);
    await writeFile(wrongArchivePath, fixture.bytes);
    await expect(extractVerifiedNpmCliArchive({
      archivePath: wrongArchivePath,
      expectedSha256: wrongSha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: fixture.projectRoot,
      destinationPath: join(fixture.root, "out"),
    })).rejects.toThrow("approved SHA-256 digest");
  });

  it("rejects wrong package identity, version, or Node engine metadata", async () => {
    for (const options of [
      { wrongName: true },
      { wrongVersion: "10.8.3" },
      { wrongEngine: ">=99" },
    ]) {
      const fixture = await makeArchive(options);
      await expect(extractVerifiedNpmCliArchive({
        archivePath: fixture.archivePath,
        expectedSha256: fixture.sha256,
        expectedVersion: version,
        expectedNodeEngine: nodeEngine,
        projectRoot: fixture.projectRoot,
        destinationPath: join(fixture.root, "out"),
      })).rejects.toThrow("identity, Node engine, or npm entrypoint");
    }
  });

  it("rejects control characters in the expected Node engine metadata", async () => {
    const fixture = await makeArchive();
    await expect(extractVerifiedNpmCliArchive({
      archivePath: fixture.archivePath,
      expectedSha256: fixture.sha256,
      expectedVersion: version,
      expectedNodeEngine: ">=18" + String.fromCharCode(10),
      projectRoot: fixture.projectRoot,
      destinationPath: join(fixture.root, "out"),
    })).rejects.toThrow("Node engine range is invalid");
  });

  it("rejects an archive without the fixed npm CLI entrypoint", async () => {
    const fixture = await makeArchive({ includeCli: false });
    await expect(extractVerifiedNpmCliArchive({
      archivePath: fixture.archivePath,
      expectedSha256: fixture.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: fixture.projectRoot,
      destinationPath: join(fixture.root, "out"),
    })).rejects.toThrow("missing package/package.json or bin/npm-cli.js");
  });

  it("rejects links instead of relying on generic archive extraction", async () => {
    const fixture = await makeArchive({ symlinkPath: "link" });
    await expect(extractVerifiedNpmCliArchive({
      archivePath: fixture.archivePath,
      expectedSha256: fixture.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: fixture.projectRoot,
      destinationPath: join(fixture.root, "out"),
    })).rejects.toThrow("link or special file");
  });

  it("rejects case-colliding paths and decompression bombs", async () => {
    const collision = await makeArchive({
      extraFiles: { "README.md": "upper", "readme.md": "lower" },
    });
    await expect(extractVerifiedNpmCliArchive({
      archivePath: collision.archivePath,
      expectedSha256: collision.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: collision.projectRoot,
      destinationPath: join(collision.root, "out"),
    })).rejects.toThrow("case-colliding");

    const bomb = await makeArchive({ compressionBomb: true });
    await expect(extractVerifiedNpmCliArchive({
      archivePath: bomb.archivePath,
      expectedSha256: bomb.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: bomb.projectRoot,
      destinationPath: join(bomb.root, "out"),
    })).rejects.toThrow("decompression-ratio");
  });

  it("rejects extraction inside the project workspace and existing destinations", async () => {
    const fixture = await makeArchive();
    await expect(extractVerifiedNpmCliArchive({
      archivePath: fixture.archivePath,
      expectedSha256: fixture.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: fixture.projectRoot,
      destinationPath: join(fixture.projectRoot, "node_modules", "npm"),
    })).rejects.toThrow("outside the project workspace");

    const destinationPath = join(fixture.root, "existing");
    await mkdir(destinationPath);
    await expect(extractVerifiedNpmCliArchive({
      archivePath: fixture.archivePath,
      expectedSha256: fixture.sha256,
      expectedVersion: version,
      expectedNodeEngine: nodeEngine,
      projectRoot: fixture.projectRoot,
      destinationPath,
    })).rejects.toThrow();
  });
});
