import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import path from "node:path";
import { readLocalUnrealProject, type ReadLocalUnrealProjectResult } from "./local-project-reader.js";

export interface LocalUnrealProjectRegistration {
  readonly schemaVersion: 1;
  readonly projectId: string;
  readonly canonicalRoot: string;
  readonly descriptorRelativePath: string;
  readonly rootDevice: string;
  readonly rootInode: string;
  readonly registeredAt: string;
}

export interface LocalUnrealProjectRegistryStore {
  /** Must be atomic across concurrent callers and return false on duplicate roots. */
  insertIfAbsent(record: LocalUnrealProjectRegistration): Promise<boolean>;
}

export interface SelectApprovedUnrealProject {
  /** Implemented by a trusted native file/directory picker, never by remote request data. */
  readonly projectRoot: string;
  readonly descriptorPath: string;
}

export type RegisterLocalUnrealProjectResult =
  | { readonly ok: true; readonly registration: LocalUnrealProjectRegistration }
  | {
      readonly ok: false;
      readonly reason:
        | "selection_cancelled"
        | "invalid_selection"
        | "descriptor_outside_root"
        | "project_invalid"
        | "project_already_registered"
        | "registry_unavailable";
      readonly message: string;
    };

function sameFileIdentity(
  first: { dev: number | bigint; ino: number | bigint },
  second: { dev: number | bigint; ino: number | bigint },
): boolean {
  return first.dev === second.dev && first.ino === second.ino;
}

function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

/**
 * Registers a project selected through a trusted native picker.
 *
 * The remote agent cannot supply either path: the picker callback is invoked
 * locally by the companion and returns only after explicit user selection.
 * The store implementation must use restrictive OS-user permissions and
 * atomic insert semantics. This module deliberately does not choose a storage
 * backend or claim that a persistence adapter / desktop pairing flow exists.
 */
export async function registerSelectedLocalUnrealProject(
  selectProject: () => Promise<SelectApprovedUnrealProject | null>,
  store: LocalUnrealProjectRegistryStore,
  now = new Date(),
): Promise<RegisterLocalUnrealProjectResult> {
  let selection: SelectApprovedUnrealProject | null;
  try {
    selection = await selectProject();
  } catch {
    return { ok: false, reason: "invalid_selection", message: "The local project selection could not be completed." };
  }
  if (!selection) {
    return { ok: false, reason: "selection_cancelled", message: "No project was selected." };
  }

  try {
    if (
      typeof selection.projectRoot !== "string" ||
      !path.isAbsolute(selection.projectRoot) ||
      typeof selection.descriptorPath !== "string" ||
      !path.isAbsolute(selection.descriptorPath) ||
      !Number.isFinite(now.getTime())
    ) {
      return { ok: false, reason: "invalid_selection", message: "The native picker returned an invalid project selection." };
    }

    const selectedRootStat = await lstat(selection.projectRoot);
    if (!selectedRootStat.isDirectory() || selectedRootStat.isSymbolicLink()) {
      return { ok: false, reason: "invalid_selection", message: "The selected project root must be a real directory." };
    }
    const canonicalRoot = await realpath(selection.projectRoot);
    const rootStat = await lstat(canonicalRoot);
    if (
      !rootStat.isDirectory() ||
      rootStat.isSymbolicLink() ||
      !sameFileIdentity(selectedRootStat, rootStat)
    ) {
      return { ok: false, reason: "invalid_selection", message: "The selected project root changed during registration." };
    }

    const descriptorAbsolute = path.resolve(selection.descriptorPath);
    if (!isInsideRoot(canonicalRoot, descriptorAbsolute) || descriptorAbsolute === canonicalRoot) {
      return { ok: false, reason: "descriptor_outside_root", message: "The selected .uproject descriptor must be inside the selected project root." };
    }
    const descriptorRelativePath = path.relative(canonicalRoot, descriptorAbsolute).split(path.sep).join("/");
    if (!descriptorRelativePath.toLowerCase().endsWith(".uproject")) {
      return { ok: false, reason: "invalid_selection", message: "Select a valid Unreal .uproject descriptor." };
    }

    const project = await readLocalUnrealProject({
      approvedProjectRoot: canonicalRoot,
      projectPath: descriptorRelativePath,
    });
    if (!project.ok) {
      return {
        ok: false,
        reason: "project_invalid",
        message: "The selected project could not be validated safely. Check its descriptor and filesystem permissions.",
      };
    }
    const rootAfterRead = await lstat(canonicalRoot);
    if (!rootAfterRead.isDirectory() || rootAfterRead.isSymbolicLink() || !sameFileIdentity(rootStat, rootAfterRead)) {
      return { ok: false, reason: "invalid_selection", message: "The selected project root changed while it was being validated." };
    }

    const registration: LocalUnrealProjectRegistration = {
      schemaVersion: 1,
      projectId: randomUUID(),
      canonicalRoot,
      descriptorRelativePath,
      rootDevice: String(rootStat.dev),
      rootInode: String(rootStat.ino),
      registeredAt: now.toISOString(),
    };
    const inserted = await store.insertIfAbsent(registration);
    if (!inserted) {
      return { ok: false, reason: "project_already_registered", message: "This project root is already registered on this device." };
    }
    return { ok: true, registration };
  } catch {
    return { ok: false, reason: "registry_unavailable", message: "The project could not be registered safely." };
  }
}


export type VerifyLocalUnrealProjectRegistrationResult =
  | { readonly ok: true; readonly project: Extract<ReadLocalUnrealProjectResult, { ok: true }> }
  | {
      readonly ok: false;
      readonly reason: "invalid_registration" | "project_root_changed" | "project_unavailable";
      readonly message: string;
    };

/**
 * Revalidates the registered root identity immediately before a local operation.
 * Callers must not cache a successful result as a permanent authorization grant.
 * This detects common replacement/symlink changes; it is not an OS sandbox and
 * does not eliminate races between validation and subsequent filesystem use.
 */
export async function verifyRegisteredLocalUnrealProject(
  registration: LocalUnrealProjectRegistration,
): Promise<VerifyLocalUnrealProjectRegistrationResult> {
  try {
    if (
      registration.schemaVersion !== 1 ||
      !path.isAbsolute(registration.canonicalRoot) ||
      !registration.projectId ||
      !registration.descriptorRelativePath.toLowerCase().endsWith(".uproject")
    ) {
      return { ok: false, reason: "invalid_registration", message: "The saved project registration is invalid." };
    }
    const rootStat = await lstat(registration.canonicalRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return { ok: false, reason: "project_root_changed", message: "The registered project root is no longer the same directory." };
    }
    const canonicalNow = await realpath(registration.canonicalRoot);
    if (
      canonicalNow !== registration.canonicalRoot ||
      String(rootStat.dev) !== registration.rootDevice ||
      String(rootStat.ino) !== registration.rootInode
    ) {
      return { ok: false, reason: "project_root_changed", message: "The registered project root identity has changed. Re-register the project locally." };
    }
    const project = await readLocalUnrealProject({
      approvedProjectRoot: registration.canonicalRoot,
      projectPath: registration.descriptorRelativePath,
    });
    if (!project.ok) {
      return { ok: false, reason: "project_unavailable", message: "The registered Unreal project could not be safely inspected." };
    }
    const rootAfterRead = await lstat(registration.canonicalRoot);
    const canonicalAfterRead = await realpath(registration.canonicalRoot);
    if (
      !rootAfterRead.isDirectory() ||
      rootAfterRead.isSymbolicLink() ||
      canonicalAfterRead !== registration.canonicalRoot ||
      !sameFileIdentity(rootStat, rootAfterRead)
    ) {
      return { ok: false, reason: "project_root_changed", message: "The registered project root changed during validation." };
    }
    return { ok: true, project };
  } catch {
    return { ok: false, reason: "project_unavailable", message: "The registered Unreal project is unavailable." };
  }
}
