import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { inspectNpmTarball } from "./npm-tarball-preflight-runner.mjs";

const artifactPath = process.argv[2];
if (
  typeof artifactPath !== "string" ||
  !/^\/vercel\/sandbox\/project\/\.engineering-director\/artifacts\/[a-f0-9]{64}\.tgz$/.test(artifactPath)
) {
  process.stderr.write("NPM_ARCHIVE_PREFLIGHT_FAILED\n");
  process.exitCode = 1;
} else {
  try {
    const bytes = await readFile(artifactPath);
    const report = await inspectNpmTarball(bytes);
    const expectedSha256 = basename(artifactPath, ".tgz");
    if (report.sha256 !== expectedSha256) {
      throw new Error("artifact path digest mismatch");
    }
    process.stdout.write(JSON.stringify(report));
  } catch {
    process.stderr.write("NPM_ARCHIVE_PREFLIGHT_FAILED\n");
    process.exitCode = 1;
  }
}
