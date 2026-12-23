import type { UnrealProjectDiscoveryResult } from "./project-discovery.js";
import {
  resolveUnrealEngineAssociation,
  type UnrealEngineAssociationResolution,
  type UnrealEngineDiscoveryResult,
  type UnrealHostPlatform,
} from "./engine-installation-discovery.js";

export type UnrealCapabilityImplementationState = "not_implemented";

export interface UnrealCapabilityReport {
  readonly schemaVersion: 1;
  readonly hostPlatform: UnrealHostPlatform;
  readonly project:
    | {
        readonly status: "discovered";
        readonly name: string;
        readonly kind: "cpp" | "blueprint" | "unknown";
        readonly engineAssociation: string | null;
        readonly warnings: readonly string[];
        readonly inventoryCounts: {
          readonly sourceFiles: number;
          readonly buildFiles: number;
          readonly targetFiles: number;
          readonly contentRoots: number;
          readonly configFiles: number;
          readonly pluginDescriptors: number;
        };
      }
    | {
        readonly status: "unavailable";
        readonly reason: string;
        readonly message: string;
      };
  readonly engineDiscovery: {
    readonly status: "found" | "none_found_in_scanned_locations";
    readonly scannedManifestDirectoryCount: number;
    readonly installations: UnrealEngineDiscoveryResult["installations"];
    readonly warnings: UnrealEngineDiscoveryResult["warnings"];
  };
  readonly projectEngineAssociation:
    | UnrealEngineAssociationResolution
    | { readonly status: "not_applicable" };
  readonly implementation: {
    readonly authenticatedLocalCompanion: UnrealCapabilityImplementationState;
    readonly editorAutomation: UnrealCapabilityImplementationState;
    readonly unrealCppBuild: UnrealCapabilityImplementationState;
    readonly blueprintAndAssetAuthoring: UnrealCapabilityImplementationState;
    readonly automatedPlayTesting: UnrealCapabilityImplementationState;
    readonly profiling: UnrealCapabilityImplementationState;
    readonly packaging: UnrealCapabilityImplementationState;
  };
}

export interface UnrealCapabilityReportInput {
  readonly hostPlatform: UnrealHostPlatform;
  readonly project: UnrealProjectDiscoveryResult;
  readonly engineDiscovery: UnrealEngineDiscoveryResult;
  readonly scannedManifestDirectoryCount: number;
}

/**
 * Combine independently validated, read-only project and engine discovery into
 * a truthful capability snapshot. Presence of an editor binary is reported as
 * detection only; this function does not imply process launch, authorization,
 * project compatibility, build success, or runtime verification.
 */
export function buildUnrealCapabilityReport(
  input: UnrealCapabilityReportInput,
): UnrealCapabilityReport {
  if (
    !Number.isSafeInteger(input.scannedManifestDirectoryCount) ||
    input.scannedManifestDirectoryCount < 0
  ) {
    throw new RangeError("scannedManifestDirectoryCount must be a non-negative integer.");
  }

  const project = input.project.ok
    ? {
        status: "discovered" as const,
        name: input.project.project.name,
        kind: input.project.project.kind,
        engineAssociation: input.project.project.engineAssociation,
        warnings: input.project.warnings,
        inventoryCounts: {
          sourceFiles: input.project.inventory.sourceFiles.length,
          buildFiles: input.project.inventory.buildFiles.length,
          targetFiles: input.project.inventory.targetFiles.length,
          contentRoots: input.project.inventory.contentRoots.length,
          configFiles: input.project.inventory.configFiles.length,
          pluginDescriptors: input.project.inventory.pluginDescriptors.length,
        },
      }
    : {
        status: "unavailable" as const,
        reason: input.project.reason,
        message: input.project.message,
      };

  return {
    schemaVersion: 1,
    hostPlatform: input.hostPlatform,
    project,
    engineDiscovery: {
      status: input.engineDiscovery.installations.length > 0
        ? "found"
        : "none_found_in_scanned_locations",
      scannedManifestDirectoryCount: input.scannedManifestDirectoryCount,
      installations: input.engineDiscovery.installations,
      warnings: input.engineDiscovery.warnings,
    },
    projectEngineAssociation: input.project.ok
      ? resolveUnrealEngineAssociation(
          input.project.project.engineAssociation,
          input.engineDiscovery.installations,
        )
      : { status: "not_applicable" },
    implementation: {
      authenticatedLocalCompanion: "not_implemented",
      editorAutomation: "not_implemented",
      unrealCppBuild: "not_implemented",
      blueprintAndAssetAuthoring: "not_implemented",
      automatedPlayTesting: "not_implemented",
      profiling: "not_implemented",
      packaging: "not_implemented",
    },
  };
}
