import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { inspectNpmTarball } from "./npm-tarball-preflight-runner.mjs";

const projectRoot = resolve(process.cwd());
const suppliedPath = process.argv[2];
const artifactPath = typeof suppliedPath === "string" ? resolve(suppliedPath) : "";
const relativePath = artifactPath ? relative(projectRoot, artifactPath).split(sep).join("/") : "";
if (
  !relativePath ||
  relativePath.startsWith("../") ||
  relativePath === ".." ||
  !/^\.engineering-director\/artifacts\/[a-f0-9]{64}\.tgz$/.test(relativePath)
) {
  process.stderr.write("NPM_ARCHIVE_PREFLIGHT_FAILED\n");
  process.exitCode = 1;
} else {
  try {
    const bytes = await readFile(artifactPath);
    const report = await inspectNpmTarball(bytes);
    const expectedSha256 = relativePath.split("/").at(-1).slice(0, -4);
    if (report.sha256 !== expectedSha256) {
      throw new Error("artifact path digest mismatch");
    }
    process.stdout.write(JSON.stringify(report));
  } catch {
    process.stderr.write("NPM_ARCHIVE_PREFLIGHT_FAILED\n");
    process.exitCode = 1;
  }
}
