import { createRequire } from "node:module";
import { lstat, readFile, readdir } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const EXPECTED_TAR_VERSION = "8.1.12";
const MAX_RUNTIME_FILES = 500;
const MAX_RUNTIME_BYTES = 5 * 1024 * 1024;
const PROJECT_ROOT = "/vercel/sandbox/project";
const PREFLIGHT_DIRECTORY = ".engineering-director/preflight";

export interface NpmPreflightRuntimeFile {
  path: string;
  content: Buffer;
}

async function collectJavaScriptFiles(
  directory: string,
  packageRoot: string,
): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    const absolutePath = join(directory, entry.name);
    const metadata = await lstat(absolutePath);
    if (metadata.isSymbolicLink()) {
      throw new Error("The pinned tar parser package contains a symbolic link.");
    }
    if (metadata.isDirectory()) {
      results.push(...await collectJavaScriptFiles(absolutePath, packageRoot));
      continue;
    }
    if (!metadata.isFile() || !entry.name.endsWith(".js")) continue;

    const relativePath = relative(packageRoot, absolutePath);
    if (
      relativePath.startsWith("..") ||
      resolve(packageRoot, relativePath) !== absolutePath
    ) {
      throw new Error("The pinned tar parser package path escaped its installation directory.");
    }
    results.push(relativePath);
    if (results.length > MAX_RUNTIME_FILES) {
      throw new Error("The pinned tar parser runtime exceeds its file-count limit.");
    }
  }
  return results;
}

/**
 * Packages the exact pinned tar parser and portable preflight/extraction scripts for
 * transfer into a disposable microVM. Only trusted application dependency
 * files are read; no project-controlled path participates in this operation.
 */
export async function loadNpmPreflightRuntimeFiles(): Promise<NpmPreflightRuntimeFile[]> {
  const require = createRequire(import.meta.url);
  const cjsEntry = require.resolve("tar");
  const packageRoot = resolve(dirname(cjsEntry), "../..");
  const packageMetadata = JSON.parse(
    await readFile(join(packageRoot, "package.json"), "utf8"),
  ) as { name?: unknown; version?: unknown };

  if (packageMetadata.name !== "tar" || packageMetadata.version !== EXPECTED_TAR_VERSION) {
    throw new Error("The installed tar parser does not match the pinned runtime version.");
  }

  const esmRoot = join(packageRoot, "dist", "esm");
  const parserFiles = await collectJavaScriptFiles(esmRoot, packageRoot);
  const files: NpmPreflightRuntimeFile[] = [{
    path: `${PROJECT_ROOT}/node_modules/tar/package.json`,
    content: Buffer.from(JSON.stringify({
      name: "tar",
      version: EXPECTED_TAR_VERSION,
      type: "module",
      exports: "./dist/esm/index.min.js",
    })),
  }];

  let totalBytes = files[0].content.byteLength;
  for (const relativePath of parserFiles) {
    const content = await readFile(join(packageRoot, relativePath));
    totalBytes += content.byteLength;
    if (totalBytes > MAX_RUNTIME_BYTES) {
      throw new Error("The pinned tar parser runtime exceeds its byte-size limit.");
    }
    files.push({
      path: `${PROJECT_ROOT}/node_modules/tar/${relativePath.split(sep).join("/")}`,
      content,
    });
  }

  const runnerPath = fileURLToPath(new URL("./npm-tarball-preflight-runner.mjs", import.meta.url));
  const cliPath = fileURLToPath(new URL("./npm-tarball-preflight-cli.mjs", import.meta.url));
  const extractRunnerPath = fileURLToPath(new URL("./npm-cli-extract-runner.mjs", import.meta.url));
  const extractCliPath = fileURLToPath(new URL("./npm-cli-extract-cli.mjs", import.meta.url));
  const runner = await readFile(runnerPath);
  const cli = await readFile(cliPath);
  const extractRunner = await readFile(extractRunnerPath);
  const extractCli = await readFile(extractCliPath);
  totalBytes += runner.byteLength + cli.byteLength + extractRunner.byteLength + extractCli.byteLength;
  if (totalBytes > MAX_RUNTIME_BYTES) {
    throw new Error("The npm archive preflight runtime exceeds its total byte-size limit.");
  }

  files.push(
    {
      path: `${PROJECT_ROOT}/${PREFLIGHT_DIRECTORY}/npm-tarball-preflight-runner.mjs`,
      content: runner,
    },
    {
      path: `${PROJECT_ROOT}/${PREFLIGHT_DIRECTORY}/npm-tarball-preflight-cli.mjs`,
      content: cli,
    },
    {
      path: `${PROJECT_ROOT}/${PREFLIGHT_DIRECTORY}/npm-cli-extract-runner.mjs`,
      content: extractRunner,
    },
    {
      path: `${PROJECT_ROOT}/${PREFLIGHT_DIRECTORY}/npm-cli-extract-cli.mjs`,
      content: extractCli,
    },
  );
  return files;
}
