import { describe, expect, it } from "vitest";
import { discoverUnrealProject } from "./project-discovery.js";
import {
  buildDefaultUnrealCapabilityReport,
  buildUnrealCapabilityReport,
  type UnrealCapabilityReportInput,
} from "./capability-report.js";
import type { UnrealEngineInstallation } from "./engine-installation-discovery.js";

const engine: UnrealEngineInstallation = {
  root: "/engines/5.5.2",
  editorExecutable: "/engines/5.5.2/Engine/Binaries/Linux/UnrealEditor",
  version: "5.5.2",
  majorVersion: 5,
  minorVersion: 5,
  patchVersion: 2,
  changelist: 12345678,
  appName: "UE_5.5",
  sourcePath: "/manifests/UE_5.5.item",
  sourceKind: "legacy_manifest",
};

function projectResult(engineAssociation: string | null = "5.5") {
  return discoverUnrealProject({
    projectPath: "Sample/Sample.uproject",
    descriptorText: JSON.stringify({
      FileVersion: 3,
      EngineAssociation: engineAssociation,
      Modules: [{ Name: "Sample", Type: "Runtime" }],
    }),
    files: [
      "Sample/Source/Sample/Sample.Build.cs",
      "Sample/Source/Sample/Sample.cpp",
      "Sample/Source/Sample.Target.cs",
      "Sample/Content/Maps/Main.umap",
      "Sample/Config/DefaultEngine.ini",
      "Sample/Plugins/Example/Example.uplugin",
    ],
  });
}

function input(overrides: Partial<UnrealCapabilityReportInput> = {}): UnrealCapabilityReportInput {
  return {
    hostPlatform: "linux",
    project: projectResult(),
    engineDiscovery: { installations: [engine], warnings: [] },
    scannedLocationCount: 1,
    ...overrides,
  };
}

describe("buildUnrealCapabilityReport", () => {
  it("combines project inventory and detected engine association without overstating verification", () => {
    const report = buildUnrealCapabilityReport(input());
    expect(report).toMatchObject({
      schemaVersion: 1,
      hostPlatform: "linux",
      project: {
        status: "discovered",
        name: "Sample",
        kind: "cpp",
        engineAssociation: "5.5",
        inventoryCounts: {
          sourceFiles: 1,
          buildFiles: 1,
          targetFiles: 1,
          contentRoots: 1,
          configFiles: 1,
          pluginDescriptors: 1,
        },
      },
      engineDiscovery: {
        status: "found",
        scannedLocationCount: 1,
        installations: [{ version: "5.5.2" }],
      },
      projectEngineAssociation: { status: "matched", matches: [{ version: "5.5.2" }] },
      implementation: {
        authenticatedLocalCompanion: "not_implemented",
        editorAutomation: "not_implemented",
        unrealCppBuild: "not_implemented",
        blueprintAndAssetAuthoring: "not_implemented",
        automatedPlayTesting: "not_implemented",
        profiling: "not_implemented",
        packaging: "not_implemented",
      },
    });
  });

  it("reports no engines only within the scanned manifest locations", () => {
    const report = buildUnrealCapabilityReport(input({
      engineDiscovery: {
        installations: [],
        warnings: [{ code: "manifest_directory_unavailable", path: "/manifests" }],
      },
      scannedLocationCount: 1,
    }));
    expect(report.engineDiscovery).toMatchObject({
      status: "none_found_in_scanned_locations",
      scannedLocationCount: 1,
      warnings: [{ code: "manifest_directory_unavailable" }],
    });
    expect(report.projectEngineAssociation).toMatchObject({
      status: "unmatched",
      association: "5.5",
    });
  });

  it("does not resolve an engine association when project discovery failed", () => {
    const invalidProject = discoverUnrealProject({
      projectPath: "../unsafe.uproject",
      descriptorText: "{}",
      files: [],
    });
    const report = buildUnrealCapabilityReport(input({ project: invalidProject }));
    expect(report.project.status).toBe("unavailable");
    expect(report.projectEngineAssociation).toEqual({ status: "not_applicable" });
  });

  it("rejects invalid scan counts", () => {
    expect(() => buildUnrealCapabilityReport(input({
      scannedLocationCount: -1,
    }))).toThrow("non-negative integer");
  });

  it("builds a complete default-host report from the conventional engine locations", async () => {
    const report = await buildDefaultUnrealCapabilityReport({
      hostPlatform: "linux",
      project: projectResult(),
      environment: {},
      homeDirectory: "/tmp/engineering-director-unreal-test-home",
    });
    expect(report.hostPlatform).toBe("linux");
    expect(report.project.status).toBe("discovered");
    expect(report.engineDiscovery).toMatchObject({
      status: "none_found_in_scanned_locations",
      scannedLocationCount: 1,
      installations: [],
      warnings: [{ code: "installation_journal_unavailable" }],
    });
    expect(report.projectEngineAssociation).toMatchObject({
      status: "unmatched",
      association: "5.5",
    });
  });

});
