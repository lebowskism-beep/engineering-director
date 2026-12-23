import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readLocalUnrealProject } from "./local-project-reader.js";

const temporaryRoots: string[] = [];

async function makeProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "ed-unreal-reader-"));
  temporaryRoots.push(root);
  await mkdir(path.join(root, "Content", "Maps"), { recursive: true });
  await mkdir(path.join(root, "Source", "Game"), { recursive: true });
  await writeFile(path.join(root, "Game.uproject"), JSON.stringify({
    FileVersion: 3,
    EngineAssociation: "5.6",
    Modules: [{ Name: "Game", Type: "Runtime" }],
  }));
  await writeFile(path.join(root, "Content", "Maps", "Main.umap"), "fixture");
  await writeFile(path.join(root, "Source", "Game", "Game.Build.cs"), "fixture");
  await writeFile(path.join(root, "Source", "Game", "Game.cpp"), "fixture");
  return root;
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("local Unreal project reader", () => {
  it("reads a bounded project inventory beneath the approved root without modifying files", async () => {
    const root = await makeProject();
    const result = await readLocalUnrealProject({
      approvedProjectRoot: root,
      projectPath: "Game.uproject",
    });

    expect(result).toMatchObject({
      ok: true,
      discovery: {
        project: { name: "Game", kind: "cpp", engineAssociation: "5.6" },
        inventory: {
          sourceFiles: ["Source/Game/Game.cpp"],
          buildFiles: ["Source/Game/Game.Build.cs"],
          contentRoots: ["Content/Maps"],
        },
      },
      skippedSymlinks: [],
    });
    expect(await readFile(path.join(root, "Game.uproject"), "utf8")).toContain('"EngineAssociation":"5.6"');
  });

  it("skips directory symlinks and never inventories files outside the approved root", async () => {
    const root = await makeProject();
    const outside = await mkdtemp(path.join(os.tmpdir(), "ed-unreal-outside-"));
    temporaryRoots.push(outside);
    await writeFile(path.join(outside, "Secret.cpp"), "not part of this project");
    await symlink(outside, path.join(root, "External"), "dir");

    const result = await readLocalUnrealProject({
      approvedProjectRoot: root,
      projectPath: "Game.uproject",
    });

    expect(result).toMatchObject({ ok: true, skippedSymlinks: ["External"] });
    if (result.ok) {
      expect(result.discovery.inventory.sourceFiles).not.toContain("External/Secret.cpp");
    }
  });

  it("rejects a descriptor reached through a symlink", async () => {
    const root = await makeProject();
    await symlink(path.join(root, "Game.uproject"), path.join(root, "Linked.uproject"));

    expect(await readLocalUnrealProject({
      approvedProjectRoot: root,
      projectPath: "Linked.uproject",
    })).toMatchObject({ ok: false, reason: "symlink_rejected" });
  });

  it("rejects traversal and absolute descriptor paths before filesystem access", async () => {
    const root = await makeProject();
    for (const projectPath of ["../outside.uproject", "/tmp/Game.uproject", "C:\\Game.uproject"]) {
      expect(await readLocalUnrealProject({
        approvedProjectRoot: root,
        projectPath,
      })).toMatchObject({ ok: false, reason: "invalid_project_path" });
    }
  });


  it("rejects an approved root supplied through a directory symlink", async () => {
    const root = await makeProject();
    const linkContainer = await mkdtemp(path.join(os.tmpdir(), "ed-unreal-root-link-"));
    temporaryRoots.push(linkContainer);
    const linkedRoot = path.join(linkContainer, "linked-project");
    await symlink(root, linkedRoot, "dir");

    expect(await readLocalUnrealProject({
      approvedProjectRoot: linkedRoot,
      projectPath: "Game.uproject",
    })).toMatchObject({ ok: false, reason: "invalid_root" });
  });

  it("rejects a missing or non-directory approved root without exposing filesystem details", async () => {
    const result = await readLocalUnrealProject({
      approvedProjectRoot: path.join(os.tmpdir(), "does-not-exist-ed-project"),
      projectPath: "Game.uproject",
    });
    expect(result).toMatchObject({ ok: false, reason: "invalid_root" });
  });

  it("rejects a descriptor larger than the byte limit before decoding it", async () => {
    const root = await makeProject();
    await writeFile(path.join(root, "Game.uproject"), "x".repeat(1024 * 1024 + 1));
    expect(await readLocalUnrealProject({
      approvedProjectRoot: root,
      projectPath: "Game.uproject",
    })).toMatchObject({ ok: false, reason: "input_too_large" });
  });

});
