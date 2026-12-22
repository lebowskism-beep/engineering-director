import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { createOfflineNpmLockfile } from "./npm-offline-lockfile.js";

function run(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false" },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} exited with ${result.status}: ${result.stderr || result.stdout}`);
  }
}

describe("offline npm installation integration", () => {
  it("installs verified local tarballs offline without running package lifecycle scripts", () => {
    const root = mkdtempSync(join(tmpdir(), "engineering-director-offline-npm-"));
    const fixture = join(root, "fixture");
    const app = join(root, "app");
    const artifacts = join(app, ".engineering-director", "artifacts");
    const packed = join(root, "packed");
    mkdirSync(fixture, { recursive: true });
    mkdirSync(app, { recursive: true });
    mkdirSync(packed, { recursive: true });

    try {
      writeFileSync(join(fixture, "package.json"), JSON.stringify({
        name: "fixture",
        version: "1.0.0",
        main: "index.js",
        scripts: {
          postinstall: "node -e \"require('node:fs').writeFileSync('postinstall-ran', 'yes')\"",
        },
      }));
      writeFileSync(join(fixture, "index.js"), "module.exports = 42;\n");
      run("npm", ["pack", "--ignore-scripts", "--pack-destination", packed], fixture);

      const tarballPath = join(packed, "fixture-1.0.0.tgz");
      const tarball = readFileSync(tarballPath);
      const sha256 = createHash("sha256").update(tarball).digest("hex");
      const integrity = "sha512-" + createHash("sha512").update(tarball).digest("base64");
      const packageKey = "node_modules/fixture";
      const packageJson = {
        name: "app",
        version: "1.0.0",
        packageManager: "npm@10.9.2",
        dependencies: { fixture: "^1.0.0" },
      };
      const sourceLockfile = JSON.stringify({
        name: "app",
        version: "1.0.0",
        lockfileVersion: 3,
        packages: {
          "": {
            name: "app",
            version: "1.0.0",
            dependencies: { fixture: "^1.0.0" },
          },
          [packageKey]: {
            name: "fixture",
            version: "1.0.0",
            resolved: "https://registry.npmjs.org/fixture/-/fixture-1.0.0.tgz",
            integrity,
          },
        },
      });

      const offline = createOfflineNpmLockfile(sourceLockfile, [{ packageKey, sha256 }]);
      mkdirSync(artifacts, { recursive: true });
      writeFileSync(join(artifacts, `${sha256}.tgz`), tarball);
      writeFileSync(join(app, "package.json"), JSON.stringify(packageJson, null, 2) + "\n");
      writeFileSync(join(app, "package-lock.json"), offline.content);

      run("npm", [
        "ci",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--no-progress",
      ], app);
      run("node", ["-e", "if (require('fixture') !== 42) process.exit(1)"], app);

      expect(existsSync(join(app, "node_modules", "fixture", "postinstall-ran"))).toBe(false);
      expect(readFileSync(join(app, "package-lock.json"), "utf8")).toContain("file:.engineering-director/artifacts/");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
});
