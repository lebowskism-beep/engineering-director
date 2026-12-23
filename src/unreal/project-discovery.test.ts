import { describe, expect, it } from "vitest";
import { discoverUnrealProject } from "./project-discovery.js";

describe("read-only Unreal project discovery", () => {
  it("discovers a C++ project and inventories its source, targets, config, content, and plugins", () => {
    const result = discoverUnrealProject({
      projectPath: "Game/Game.uproject",
      descriptorText: JSON.stringify({
        FileVersion: 3,
        EngineAssociation: "5.6",
        Category: "Games",
        Description: "Test project",
        Modules: [{ Name: "Game", Type: "Runtime", LoadingPhase: "Default" }],
        Plugins: [{ Name: "EnhancedInput", Enabled: true }, { Name: "EditorScriptingUtilities", Enabled: false }],
      }),
      files: [
        "Game/Game.uproject",
        "Game/Source/Game/Game.Build.cs",
        "Game/Source/Game/Game.cpp",
        "Game/Source/Game/Game.h",
        "Game/Source/Game.Target.cs",
        "Game/Source/GameEditor.Target.cs",
        "Game/Config/DefaultEngine.ini",
        "Game/Content/Maps/Main.umap",
        "Game/Content/UI/HUD.uasset",
        "Game/Plugins/LocalPlugin/LocalPlugin.uplugin",
        "Other/Ignore.cpp",
      ],
    });

    expect(result).toMatchObject({
      ok: true,
      project: {
        name: "Game",
        projectPath: "Game/Game.uproject",
        kind: "cpp",
        fileVersion: 3,
        engineAssociation: "5.6",
        category: "Games",
        modules: [{ name: "Game", type: "Runtime", loadingPhase: "Default" }],
        plugins: [
          { name: "EnhancedInput", enabled: true },
          { name: "EditorScriptingUtilities", enabled: false },
        ],
      },
      inventory: {
        sourceFiles: ["Source/Game/Game.cpp", "Source/Game/Game.h"],
        buildFiles: ["Source/Game/Game.Build.cs"],
        targetFiles: ["Source/Game.Target.cs", "Source/GameEditor.Target.cs"],
        contentRoots: ["Content/Maps", "Content/UI"],
        configFiles: ["Config/DefaultEngine.ini"],
        pluginDescriptors: ["Plugins/LocalPlugin/LocalPlugin.uplugin"],
      },
    });
    if (result.ok) expect(result.warnings).toEqual([]);
  });

  it("recognizes a Blueprint-only project without inventing C++ modules", () => {
    const result = discoverUnrealProject({
      projectPath: "Starter.uproject",
      descriptorText: JSON.stringify({ FileVersion: 3, EngineAssociation: "5.5" }),
      files: ["Starter.uproject", "Content/Maps/Entry.umap", "Content/Blueprints/BP_Player.uasset"],
    });

    expect(result).toMatchObject({
      ok: true,
      project: { name: "Starter", kind: "blueprint", modules: [], plugins: [] },
      inventory: { sourceFiles: [], buildFiles: [], contentRoots: ["Content/Blueprints", "Content/Maps"] },
    });
  });

  it.each(["", "../Game.uproject", "/tmp/Game.uproject", "C:\\Game.uproject", "Game.txt"])(
    "rejects unsafe or non-project descriptor paths: %s",
    (projectPath) => {
      expect(discoverUnrealProject({
        projectPath,
        descriptorText: "{}",
        files: [],
      })).toMatchObject({ ok: false, reason: "invalid_project_path" });
    },
  );

  it("rejects an unsafe path in the supplied inventory", () => {
    expect(discoverUnrealProject({
      projectPath: "Game.uproject",
      descriptorText: "{}",
      files: ["Content/Map.umap", "../Secrets/key.txt"],
    })).toMatchObject({ ok: false, reason: "invalid_file_inventory" });
  });

  it.each([
    "\\\\\\\\server\\share\\Project.uproject",
    "Content\\\\..\\\\Secrets\\\\key.txt",
    "Content\\\\Map.umap:stream",
    "Content\\\\CON\\\\Asset.uasset",
    "Content\\\\Bad.\\\\Asset.uasset",
    "Content//Map.umap",
  ])("rejects Windows-specific unsafe inventory path %s", (path) => {
    expect(discoverUnrealProject({
      projectPath: "Game.uproject",
      descriptorText: "{}",
      files: [path],
    })).toMatchObject({ ok: false, reason: "invalid_file_inventory" });
  });

  it("bounds descriptor size and inventory entry count", () => {
    expect(discoverUnrealProject({
      projectPath: "Game.uproject",
      descriptorText: " ".repeat(1024 * 1024 + 1),
      files: [],
    })).toMatchObject({ ok: false, reason: "input_too_large" });

    expect(discoverUnrealProject({
      projectPath: "Game.uproject",
      descriptorText: "{}",
      files: Array.from({ length: 100_001 }, (_, index) => `Content/${index}.uasset`),
    })).toMatchObject({ ok: false, reason: "input_too_large" });

    expect(discoverUnrealProject({
      projectPath: "Game.uproject",
      descriptorText: "{}",
      files: ["x".repeat(16 * 1024 * 1024 + 1)],
    })).toMatchObject({ ok: false, reason: "input_too_large" });
  });

  it("rejects malformed JSON and non-object descriptors", () => {
    for (const descriptorText of ["{", "[]", "null", '"text"']) {
      expect(discoverUnrealProject({
        projectPath: "Game.uproject",
        descriptorText,
        files: [],
      })).toMatchObject({ ok: false, reason: "invalid_descriptor" });
    }
  });

  it("rejects malformed module and plugin collections", () => {
    for (const descriptor of [{ Modules: {} }, { Plugins: "EnhancedInput" }]) {
      expect(discoverUnrealProject({
        projectPath: "Game.uproject",
        descriptorText: JSON.stringify(descriptor),
        files: [],
      })).toMatchObject({ ok: false, reason: "invalid_descriptor" });
    }
  });

  it("deduplicates and sorts inventory paths and reports missing engine association", () => {
    const result = discoverUnrealProject({
      projectPath: "Game.uproject",
      descriptorText: "{}",
      files: ["Content/Z/Asset.uasset", "Content/A/Map.umap", "Content/A/Map.umap"],
    });

    expect(result).toMatchObject({
      ok: true,
      project: { kind: "blueprint", engineAssociation: null },
      inventory: { contentRoots: ["Content/A", "Content/Z"] },
      warnings: ["The project descriptor does not declare an EngineAssociation."],
    });
  });
});
