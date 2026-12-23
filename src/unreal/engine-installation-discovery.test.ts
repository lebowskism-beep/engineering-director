import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverDefaultUnrealEngineInstallations, discoverUnrealEngineInstallations, getDefaultUnrealEngineManifestDirectories, getDefaultUnrealEngineInstallationJournalFiles, resolveUnrealEngineAssociation, type UnrealEngineInstallation } from "./engine-installation-discovery.js";

const temporaryDirectories: string[] = [];

async function fixture(
  appName = "UE_5.5",
  version: { MajorVersion: number; MinorVersion: number; PatchVersion: number; Changelist?: number } =
    { MajorVersion: 5, MinorVersion: 5, PatchVersion: 2, Changelist: 12345678 },
) {
  const base = await mkdtemp(path.join(os.tmpdir(), "unreal-engine-discovery-"));
  temporaryDirectories.push(base);
  const manifests = path.join(base, "Manifests");
  const install = path.join(base, "UE_5.5");
  const editor = path.join(install, "Engine", "Binaries", "Linux", "UnrealEditor");
  await mkdir(manifests, { recursive: true });
  await mkdir(path.dirname(editor), { recursive: true });
  await mkdir(path.join(install, "Engine", "Build"), { recursive: true });
  await writeFile(path.join(install, "Engine", "Build", "Build.version"), JSON.stringify(version));
  await writeFile(editor, "not executed by discovery");
  await writeFile(path.join(manifests, "UE_5.5.item"), JSON.stringify({
    AppName: appName,
    InstallLocation: install,
  }));
  return { base, manifests, install, editor };
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true }),
  ));
});

describe("discoverUnrealEngineInstallations", () => {


  it("resolves major/minor and exact patch EngineAssociation values", () => {
    const installations: UnrealEngineInstallation[] = [
      {
        root: "/engines/5.5.2", editorExecutable: "/engines/5.5.2/UnrealEditor",
        version: "5.5.2", majorVersion: 5, minorVersion: 5, patchVersion: 2,
        changelist: null, appName: "UE_5.5", sourcePath: "/manifests/a.item", sourceKind: "legacy_manifest",
      },
      {
        root: "/engines/5.5.3", editorExecutable: "/engines/5.5.3/UnrealEditor",
        version: "5.5.3", majorVersion: 5, minorVersion: 5, patchVersion: 3,
        changelist: null, appName: "UE_5.5", sourcePath: "/manifests/b.item", sourceKind: "legacy_manifest",
      },
      {
        root: "/engines/5.6.0", editorExecutable: "/engines/5.6.0/UnrealEditor",
        version: "5.6.0", majorVersion: 5, minorVersion: 6, patchVersion: 0,
        changelist: null, appName: "UE_5.6", sourcePath: "/manifests/c.item", sourceKind: "legacy_manifest",
      },
    ];

    expect(resolveUnrealEngineAssociation("5.5", installations)).toMatchObject({
      status: "ambiguous", association: "5.5", matches: [{ version: "5.5.2" }, { version: "5.5.3" }],
    });
    expect(resolveUnrealEngineAssociation("UE_5.5.3", installations)).toMatchObject({
      status: "matched", matches: [{ version: "5.5.3" }],
    });
    expect(resolveUnrealEngineAssociation("5.6.1", installations)).toMatchObject({
      status: "unmatched", association: "5.6.1",
    });
    expect(resolveUnrealEngineAssociation("{source-build-guid}", installations)).toMatchObject({
      status: "unmatched",
    });
    expect(resolveUnrealEngineAssociation(null, installations)).toMatchObject({
      status: "missing", matches: [],
    });
  });

  it("returns conventional Epic Launcher manifest locations for Windows and macOS", () => {
    expect(getDefaultUnrealEngineManifestDirectories(
      "win32",
      { ProgramData: "C:\\ProgramData" },
      "C:\\Users\\Tester",
    )).toEqual(["C:\\ProgramData\\Epic\\EpicGamesLauncher\\Data\\Manifests"]);
    expect(getDefaultUnrealEngineManifestDirectories(
      "darwin",
      {},
      "/Users/tester",
    )).toEqual([
      "/Users/tester/Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests",
    ]);
    expect(getDefaultUnrealEngineManifestDirectories("linux", {}, "/home/tester")).toEqual([]);
    expect(getDefaultUnrealEngineManifestDirectories("win32", { ProgramData: "relative" })).toEqual([]);
  });

  it("discovers a valid launcher installation without executing it", async () => {
    const f = await fixture();
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(result.installations).toHaveLength(1);
    expect(result.installations[0]).toMatchObject({
      root: f.install,
      editorExecutable: f.editor,
      version: "5.5.2",
      majorVersion: 5,
      minorVersion: 5,
      patchVersion: 2,
      changelist: 12345678,
      appName: "UE_5.5",
    });
    expect(result.warnings).toEqual([]);
  });

  it("rejects unsupported host platforms and invalid manifest limits", async () => {
    await expect(discoverUnrealEngineInstallations({
      manifestDirectories: [],
      platform: "freebsd" as never,
    })).rejects.toThrow("Unsupported");
    await expect(discoverUnrealEngineInstallations({
      manifestDirectories: [],
      maxManifestFiles: 0,
    })).rejects.toThrow("maxManifestFiles");
    await expect(discoverUnrealEngineInstallations({
      manifestDirectories: [],
      maxDirectoryEntries: 0,
    })).rejects.toThrow("maxDirectoryEntries");
    await expect(discoverUnrealEngineInstallations({
      manifestDirectories: [],
      maxJournalLines: 0,
    })).rejects.toThrow("maxJournalLines");
  });

  it("reports missing manifest directories without failing the whole scan", async () => {
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [path.join(os.tmpdir(), "missing-unreal-manifests")],
      platform: "linux",
    });
    expect(result.installations).toEqual([]);
    expect(result.warnings[0]?.code).toBe("manifest_directory_unavailable");
  });

  it("rejects malformed launcher manifests and non-absolute install locations", async () => {
    const f = await fixture();
    await writeFile(path.join(f.manifests, "bad.item"), "{");
    await writeFile(path.join(f.manifests, "relative.item"), JSON.stringify({
      AppName: "UE_5.5",
      InstallLocation: "relative/path",
    }));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(result.installations).toHaveLength(1);
    expect(result.warnings.map((warning) => warning.code)).toContain("manifest_invalid");
    expect(result.warnings.map((warning) => warning.code)).toContain("install_location_invalid");
  });


  it("rejects launcher app names that disagree with Build.version", async () => {
    const f = await fixture("UE_5.4");
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(result.installations).toEqual([]);
    expect(result.warnings[0]?.code).toBe("build_version_invalid");
  });

  it("rejects invalid build version metadata and missing editor binaries", async () => {
    const f = await fixture("UE_5.5", { MajorVersion: 0, MinorVersion: 5, PatchVersion: 2 });
    const invalidVersion = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(invalidVersion.installations).toEqual([]);
    expect(invalidVersion.warnings[0]?.code).toBe("build_version_invalid");

    await writeFile(path.join(f.install, "Engine", "Build", "Build.version"), JSON.stringify({
      MajorVersion: 5, MinorVersion: 5, PatchVersion: 2,
    }));
    await rm(f.editor);
    const missingEditor = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(missingEditor.installations).toEqual([]);
    expect(missingEditor.warnings[0]?.code).toBe("editor_executable_missing");
  });

  it("skips symlinked manifest files and rejects symlinked install roots", async () => {
    const f = await fixture();
    const linkedManifest = path.join(f.manifests, "linked.item");
    await symlink(path.join(f.manifests, "UE_5.5.item"), linkedManifest);
    const linkedRoot = path.join(f.base, "LinkedUE");
    await symlink(f.install, linkedRoot);
    await writeFile(path.join(f.manifests, "linked-root.item"), JSON.stringify({
      AppName: "UE_5.5",
      InstallLocation: linkedRoot,
    }));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(result.installations).toHaveLength(1);
    expect(result.warnings.map((warning) => warning.code)).toContain("engine_root_unavailable");
  });

  it("rejects editor symlinks that point outside the installation root", async () => {
    const f = await fixture();
    const outside = path.join(f.base, "outside-editor");
    await writeFile(outside, "not an Unreal Editor");
    await rm(f.editor);
    await symlink(outside, f.editor);
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(result.installations).toEqual([]);
    expect(result.warnings[0]?.code).toBe("editor_executable_missing");
  });

  it("deduplicates installs and sorts versions numerically", async () => {
    const f = await fixture();
    await writeFile(path.join(f.manifests, "duplicate.item"), JSON.stringify({
      AppName: "UE_5.5",
      InstallLocation: f.install,
    }));
    const secondInstall = path.join(f.base, "UE_5.10");
    const secondEditor = path.join(secondInstall, "Engine", "Binaries", "Linux", "UnrealEditor");
    await mkdir(path.dirname(secondEditor), { recursive: true });
    await mkdir(path.join(secondInstall, "Engine", "Build"), { recursive: true });
    await writeFile(path.join(secondInstall, "Engine", "Build", "Build.version"), JSON.stringify({
      MajorVersion: 5, MinorVersion: 10, PatchVersion: 0,
    }));
    await writeFile(secondEditor, "not executed");
    await writeFile(path.join(f.manifests, "UE_5.10.item"), JSON.stringify({
      AppName: "UE_5.10",
      InstallLocation: secondInstall,
    }));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
    });
    expect(result.installations.map((item) => item.version)).toEqual(["5.5.2", "5.10.0"]);
  });

  it("enforces the manifest count limit", async () => {
    const f = await fixture();
    await writeFile(path.join(f.manifests, "second.item"), JSON.stringify({
      AppName: "UE_5.5",
      InstallLocation: f.install,
    }));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
      maxManifestFiles: 1,
    });
    expect(result.warnings.map((warning) => warning.code)).toContain("manifest_limit_reached");
  });

  it("returns conventional Epic Launcher v2 journal paths", () => {
    expect(getDefaultUnrealEngineInstallationJournalFiles(
      "win32", { LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local" },
    )).toEqual(["C:\\Users\\tester\\AppData\\Local\\com.epicgames.eglv2\\installations.jsonl"]);
    expect(getDefaultUnrealEngineInstallationJournalFiles(
      "darwin", {}, "/Users/tester",
    )).toEqual(["/Users/tester/Library/Application Support/com.epicgames.eglv2/installations.jsonl"]);
    expect(getDefaultUnrealEngineInstallationJournalFiles(
      "linux", {}, "/home/tester",
    )).toEqual(["/home/tester/.local/share/com.epicgames.eglv2/installations.jsonl"]);
  });

  it("discovers complete Epic Launcher v2 journal records", async () => {
    const f = await fixture();
    const journalPath = path.join(f.base, "installations.jsonl");
    await writeFile(journalPath, [
      JSON.stringify({ version: 1, writtenAt: "2026-12-23T00:00:00Z", entries: 1 }),
      JSON.stringify({
        installationId: "A".repeat(32),
        complete: true,
        dir: f.install,
        platform: "Linux",
        artifactId: "UE_5.5",
        writtenAt: "2026-12-23T00:00:01Z",
      }),
    ].join("\n"));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [],
      installationJournalFiles: [journalPath],
      platform: "linux",
    });
    expect(result.installations).toHaveLength(1);
    expect(result.installations[0]).toMatchObject({
      root: f.install,
      version: "5.5.2",
      appName: "UE_5.5",
      sourcePath: journalPath,
      sourceKind: "v2_installation_journal",
    });
    expect(result.warnings).toEqual([]);
  });

  it("keeps a prior complete record during an update and honors deletion events", async () => {
    const f = await fixture();
    const journalPath = path.join(f.base, "installations.jsonl");
    const stableId = "A".repeat(32);
    const deletedId = "B".repeat(32);
    const record = (installationId: string, complete: boolean, dir: string) => ({
      installationId, complete, dir, platform: "Linux", artifactId: "UE_5.5",
      writtenAt: "2026-12-23T00:00:01Z",
    });
    await writeFile(journalPath, [
      JSON.stringify({ version: 1, writtenAt: "2026-12-23T00:00:00Z", entries: 2 }),
      JSON.stringify(record(stableId, true, f.install)),
      JSON.stringify(record(stableId, false, path.join(f.base, "unfinished-update"))),
      JSON.stringify(record(deletedId, true, f.install)),
      JSON.stringify({ installationId: deletedId, deleted: true, writtenAt: "2026-12-23T00:00:02Z" }),
      JSON.stringify(record(deletedId, false, path.join(f.base, "unfinished-reinstall"))),
    ].join("\n"));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [],
      installationJournalFiles: [journalPath],
      platform: "linux",
    });
    expect(result.installations).toHaveLength(1);
    expect(result.installations[0]?.root).toBe(f.install);
  });

  it("rejects malformed, oversized, and symlinked installation journals", async () => {
    const f = await fixture();
    const journalPath = path.join(f.base, "installations.jsonl");
    await writeFile(journalPath, [
      JSON.stringify({ version: 1 }),
      "{",
    ].join("\n"));
    const malformed = await discoverUnrealEngineInstallations({
      manifestDirectories: [],
      installationJournalFiles: [journalPath],
      platform: "linux",
    });
    expect(malformed.installations).toEqual([]);
    expect(malformed.warnings.map((warning) => warning.code)).toContain("installation_journal_invalid");

    const oversized = await discoverUnrealEngineInstallations({
      manifestDirectories: [],
      installationJournalFiles: [journalPath],
      platform: "linux",
      maxJournalLines: 1,
    });
    expect(oversized.warnings.map((warning) => warning.code)).toContain("installation_journal_limit_reached");

    const symlinkPath = path.join(f.base, "linked-installations.jsonl");
    await symlink(journalPath, symlinkPath);
    const linked = await discoverUnrealEngineInstallations({
      manifestDirectories: [],
      installationJournalFiles: [symlinkPath],
      platform: "linux",
    });
    expect(linked.installations).toEqual([]);
    expect(linked.warnings[0]?.code).toBe("installation_journal_unavailable");
  });

  it("discovers the default platform locations together", async () => {
    const f = await fixture();
    const home = path.join(f.base, "home");
    const journalDirectory = path.join(home, ".local", "share", "com.epicgames.eglv2");
    await mkdir(journalDirectory, { recursive: true });
    const journalPath = path.join(journalDirectory, "installations.jsonl");
    await writeFile(journalPath, [
      JSON.stringify({ version: 1, writtenAt: "2026-12-23T00:00:00Z", entries: 1 }),
      JSON.stringify({
        installationId: "C".repeat(32),
        complete: true,
        dir: f.install,
        platform: "Linux",
        artifactId: "UE_5.5",
        writtenAt: "2026-12-23T00:00:01Z",
      }),
    ].join("\n"));

    const result = await discoverDefaultUnrealEngineInstallations({
      platform: "linux",
      environment: {},
      homeDirectory: home,
    });
    expect(result.scannedLocationCount).toBe(1);
    expect(result.installations).toHaveLength(1);
    expect(result.installations[0]).toMatchObject({
      root: f.install,
      sourceKind: "v2_installation_journal",
      version: "5.5.2",
    });
    expect(result.warnings).toEqual([]);
  });

  it("reports zero conventional Windows journal locations without LOCALAPPDATA", async () => {
    const result = await discoverDefaultUnrealEngineInstallations({
      platform: "win32",
      environment: {},
      homeDirectory: "C:\\\\Users\\\\tester",
    });
    expect(result.scannedLocationCount).toBe(1);
    expect(result.installations).toEqual([]);
    expect(result.warnings).toHaveLength(1);
  });

  it("rejects unsupported host platforms", async () => {
    await expect(discoverDefaultUnrealEngineInstallations({
      platform: "freebsd" as never,
      environment: {},
      homeDirectory: "/home/tester",
    })).rejects.toThrow("Unsupported Unreal Engine host platform");
  });


  it("bounds every manifest-directory entry, including ignored and symlink entries", async () => {
    const f = await fixture();
    await writeFile(path.join(f.manifests, "ignored.txt"), "ignored");
    await symlink(path.join(f.manifests, "UE_5.5.item"), path.join(f.manifests, "ignored-link.item"));
    const result = await discoverUnrealEngineInstallations({
      manifestDirectories: [f.manifests],
      platform: "linux",
      maxDirectoryEntries: 1,
    });
    expect(result.warnings.map((warning) => warning.code)).toContain("manifest_limit_reached");
  });

});
