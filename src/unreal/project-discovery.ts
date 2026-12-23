export type UnrealProjectKind = "cpp" | "blueprint" | "unknown";

export interface UnrealProjectModule {
  readonly name: string;
  readonly type: string | null;
  readonly loadingPhase: string | null;
}

export interface UnrealProjectPlugin {
  readonly name: string;
  readonly enabled: boolean;
}

export interface UnrealProjectInventory {
  readonly sourceFiles: readonly string[];
  readonly buildFiles: readonly string[];
  readonly targetFiles: readonly string[];
  readonly contentRoots: readonly string[];
  readonly configFiles: readonly string[];
  readonly pluginDescriptors: readonly string[];
}

export interface UnrealProjectDiscoveryInput {
  /** Project-relative .uproject path. */
  readonly projectPath: string;
  /** Exact UTF-8 contents of the .uproject descriptor. */
  readonly descriptorText: string;
  /** Project-relative file paths from a read-only directory walk. */
  readonly files: readonly string[];
}

export interface UnrealProjectDiscoverySuccess {
  readonly ok: true;
  readonly project: {
    readonly name: string;
    readonly projectPath: string;
    readonly kind: UnrealProjectKind;
    readonly fileVersion: number | null;
    readonly engineAssociation: string | null;
    readonly category: string | null;
    readonly description: string | null;
    readonly modules: readonly UnrealProjectModule[];
    readonly plugins: readonly UnrealProjectPlugin[];
  };
  readonly inventory: UnrealProjectInventory;
  readonly warnings: readonly string[];
}

export interface UnrealProjectDiscoveryFailure {
  readonly ok: false;
  readonly reason: "invalid_project_path" | "invalid_descriptor" | "invalid_file_inventory" | "input_too_large";
  readonly message: string;
}

export type UnrealProjectDiscoveryResult =
  | UnrealProjectDiscoverySuccess
  | UnrealProjectDiscoveryFailure;

const MAX_PROJECT_DESCRIPTOR_BYTES = 1024 * 1024;
const MAX_PROJECT_INVENTORY_FILES = 100_000;
const MAX_PROJECT_INVENTORY_BYTES = 16 * 1024 * 1024;
const MAX_PROJECT_PATH_LENGTH = 1_024;

function normalizeRelativePath(value: string): string | null {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    value.length > MAX_PROJECT_PATH_LENGTH ||
    value.includes("\0") ||
    value.startsWith("/") ||
    value.startsWith("\\\\") ||
    /^[a-zA-Z]:/.test(value)
  ) {
    return null;
  }

  const normalized = value.replace(/\\/g, "/");
  const segments = normalized.split("/");
  if (segments.some((segment) =>
    segment.length === 0 ||
    segment === "." ||
    segment === ".." ||
    segment.includes(":") ||
    /[. ]$/.test(segment) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(segment) ||
    /[\u0000-\u001f\u007f]/.test(segment),
  )) {
    return null;
  }
  return normalized;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Read-only Unreal project discovery over an already enumerated project file list.
 *
 * This function performs no filesystem access, process execution, network access,
 * or asset mutation. Callers are responsible for obtaining descriptor text and
 * a bounded, project-scoped file inventory through an authorized local provider.
 */
export function discoverUnrealProject(
  input: UnrealProjectDiscoveryInput,
): UnrealProjectDiscoveryResult {
  if (
    typeof input.descriptorText !== "string" ||
    Buffer.byteLength(input.descriptorText, "utf8") > MAX_PROJECT_DESCRIPTOR_BYTES
  ) {
    return {
      ok: false,
      reason: "input_too_large",
      message: "The Unreal project descriptor exceeds the 1 MiB size limit.",
    };
  }

  if (!Array.isArray(input.files) || input.files.length > MAX_PROJECT_INVENTORY_FILES) {
    return {
      ok: false,
      reason: "input_too_large",
      message: "The Unreal project file inventory exceeds the 100,000-entry limit.",
    };
  }

  const projectPath = normalizeRelativePath(input.projectPath);
  if (!projectPath || !projectPath.toLowerCase().endsWith(".uproject")) {
    return {
      ok: false,
      reason: "invalid_project_path",
      message: "The project descriptor must be a safe project-relative .uproject path.",
    };
  }

  const projectName = projectPath.slice(projectPath.lastIndexOf("/") + 1, -".uproject".length);
  const projectDirectory = projectPath.includes("/")
    ? projectPath.slice(0, projectPath.lastIndexOf("/"))
    : "";
  const normalizedFiles: string[] = [];
  let inventoryBytes = 0;

  for (const path of input.files) {
    if (typeof path !== "string") {
      return {
        ok: false,
        reason: "invalid_file_inventory",
        message: "The project file inventory contains a non-string path.",
      };
    }
    inventoryBytes += Buffer.byteLength(path, "utf8");
    if (inventoryBytes > MAX_PROJECT_INVENTORY_BYTES) {
      return {
        ok: false,
        reason: "input_too_large",
        message: "The Unreal project file inventory exceeds the 16 MiB size limit.",
      };
    }

    const normalized = normalizeRelativePath(path);
    if (!normalized) {
      return {
        ok: false,
        reason: "invalid_file_inventory",
        message: "The project file inventory contains an unsafe or invalid relative path.",
      };
    }
    normalizedFiles.push(normalized);
  }

  let descriptor: unknown;
  try {
    descriptor = JSON.parse(input.descriptorText);
  } catch {
    return {
      ok: false,
      reason: "invalid_descriptor",
      message: "The Unreal project descriptor is not valid JSON.",
    };
  }

  if (!isRecord(descriptor)) {
    return {
      ok: false,
      reason: "invalid_descriptor",
      message: "The Unreal project descriptor must contain a JSON object.",
    };
  }

  const rawModules = descriptor.Modules;
  if (rawModules !== undefined && (!Array.isArray(rawModules) || !rawModules.every(isRecord))) {
    return {
      ok: false,
      reason: "invalid_descriptor",
      message: "The Unreal project Modules field must be an array of module objects.",
    };
  }

  const rawPlugins = descriptor.Plugins;
  if (rawPlugins !== undefined && (!Array.isArray(rawPlugins) || !rawPlugins.every(isRecord))) {
    return {
      ok: false,
      reason: "invalid_descriptor",
      message: "The Unreal project Plugins field must be an array of plugin objects.",
    };
  }

  const modules: UnrealProjectModule[] = (rawModules ?? []).flatMap((module) => {
    const name = optionalString(module.Name);
    if (!name) return [];
    return [{
      name,
      type: optionalString(module.Type),
      loadingPhase: optionalString(module.LoadingPhase),
    }];
  });

  const plugins: UnrealProjectPlugin[] = (rawPlugins ?? []).flatMap((plugin) => {
    const name = optionalString(plugin.Name);
    if (!name) return [];
    return [{ name, enabled: plugin.Enabled === true }];
  });

  const projectPrefix = projectDirectory ? `${projectDirectory}/` : "";
  const projectFiles = [...new Set(normalizedFiles)]
    .filter((path) => !projectPrefix || path.startsWith(projectPrefix))
    .map((path) => projectPrefix ? path.slice(projectPrefix.length) : path)
    .filter(Boolean)
    .sort();

  const sourceFiles = projectFiles.filter((path) =>
    path.startsWith("Source/") && /\.(h|hpp|cpp|cc|cxx)$/i.test(path),
  );
  const buildFiles = projectFiles.filter((path) =>
    /^Source\/[^/]+\/[^/]+\.Build\.cs$/i.test(path),
  );
  const targetFiles = projectFiles.filter((path) =>
    /^Source\/[^/]+\.(Target|Editor\.Target)\.cs$/i.test(path),
  );
  const contentRoots = [...new Set(projectFiles
    .filter((path) => path.startsWith("Content/"))
    .map((path) => path.split("/").slice(0, 2).join("/")))];
  const configFiles = projectFiles.filter((path) => path.startsWith("Config/") && /\.ini$/i.test(path));
  const pluginDescriptors = projectFiles.filter((path) => path.startsWith("Plugins/") && /\.uplugin$/i.test(path));

  const kind: UnrealProjectKind = modules.length > 0 || sourceFiles.length > 0
    ? "cpp"
    : projectFiles.some((path) => path.startsWith("Content/")) ? "blueprint" : "unknown";

  const warnings: string[] = [];
  if (!optionalString(descriptor.EngineAssociation)) {
    warnings.push("The project descriptor does not declare an EngineAssociation.");
  }
  if (kind === "cpp" && buildFiles.length === 0) {
    warnings.push("C++ project detected, but no module Build.cs file was found in the inventory.");
  }
  if (kind === "unknown") {
    warnings.push("Project type could not be inferred from the available descriptor and file inventory.");
  }

  return {
    ok: true,
    project: {
      name: projectName,
      projectPath,
      kind,
      fileVersion: typeof descriptor.FileVersion === "number" ? descriptor.FileVersion : null,
      engineAssociation: optionalString(descriptor.EngineAssociation),
      category: optionalString(descriptor.Category),
      description: optionalString(descriptor.Description),
      modules,
      plugins,
    },
    inventory: {
      sourceFiles,
      buildFiles,
      targetFiles,
      contentRoots,
      configFiles,
      pluginDescriptors,
    },
    warnings,
  };
}
