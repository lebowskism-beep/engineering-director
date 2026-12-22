import { resolve } from "node:path";
import { extractVerifiedNpmCliArchive } from "./npm-cli-extract-runner.mjs";

const [expectedSha256, expectedVersion, expectedNodeEngine, ...extra] = process.argv.slice(2);
const projectRoot = resolve(process.cwd());
const archivePath = resolve(
  projectRoot,
  `.engineering-director/artifacts/${expectedSha256 ?? ""}.tgz`,
);

if (
  extra.length > 0 ||
  typeof expectedSha256 !== "string" ||
  !/^[a-f0-9]{64}$/.test(expectedSha256) ||
  typeof expectedVersion !== "string" ||
  typeof expectedNodeEngine !== "string"
) {
  process.stderr.write("NPM_CLI_EXTRACTION_FAILED\n");
  process.exitCode = 1;
} else {
  try {
    const report = await extractVerifiedNpmCliArchive({
      archivePath,
      expectedSha256,
      expectedVersion,
      expectedNodeEngine,
      projectRoot,
    });
    process.stdout.write(JSON.stringify(report));
  } catch {
    process.stderr.write("NPM_CLI_EXTRACTION_FAILED\n");
    process.exitCode = 1;
  }
}
