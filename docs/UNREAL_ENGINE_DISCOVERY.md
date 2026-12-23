# Unreal Engine Installation Discovery

## Current capability

The local Unreal discovery module can inspect legacy Epic Games Launcher `.item` manifests and the newer v2 JSONL installation journal, then report installations whose engine metadata and platform editor binary are present. It is read-only: it does not launch Unreal Editor, compile projects, alter engine files, access project content, or invoke a shell.

The discovery result means **detected**, not runnable, authorized, or verified. A binary's presence does not prove that it starts successfully or that a project can be built with it.

## Default installation sources

The older Epic Games Launcher writes `.item` manifests. `getDefaultUnrealEngineManifestDirectories()` supplies the conventional directory on Windows and macOS:

- Windows: `%ProgramData%\\Epic\\EpicGamesLauncher\\Data\\Manifests`
- macOS: `~/Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests`

The newer Epic Games Launcher v2 writes an append-only JSONL installation journal. `getDefaultUnrealEngineInstallationJournalFiles()` supplies the conventional path on all three supported desktop platforms:

- Windows: `%LOCALAPPDATA%\\com.epicgames.eglv2\\installations.jsonl`
- macOS: `~/Library/Application Support/com.epicgames.eglv2/installations.jsonl`
- Linux: `~/.local/share/com.epicgames.eglv2/installations.jsonl`

Linux source-built Unreal installations outside the Epic Launcher journal are not discovered automatically.

Use `discoverDefaultUnrealEngineInstallations()` to scan the conventional locations for the current host in one call:

```ts
import { discoverDefaultUnrealEngineInstallations } from "./engine-installation-discovery.js";

const result = await discoverDefaultUnrealEngineInstallations();
// result.scannedLocationCount records the default locations attempted.
```

The lower-level `discoverUnrealEngineInstallations()` remains available when a caller needs explicit, user-selected manifest directories or journal files.

## Validation

For each launcher installation source, discovery:

1. Requires a regular, bounded `.item` file and parses its JSON.
2. Validates the Epic `AppName` version and absolute install location.
3. Rejects symlinked install roots and checks canonical paths.
4. Reads bounded `Engine/Build/Build.version` metadata and requires the major/minor version to agree with the launcher manifest.
5. For v2 journal records, replays the bounded JSONL journal in file order, retaining the latest complete record per installation ID and honoring deletion events. Incomplete updates do not hide a previous complete install.
6. Checks the platform-specific Unreal Editor executable is a regular file inside the canonical engine root.
7. Deduplicates installations by canonical root and sorts versions numerically.

The scanner caps manifest count at 500, directory entries at 2,000 per directory, discovery locations at 32 per source type, journal records at 10,000 lines, manifest files at 256 KiB, `Build.version` at 64 KiB, and the journal at 8 MiB. Metadata reads are chunked and compare file identity and size before/after reading. It skips symlinked source files and returns warnings rather than aborting the entire scan when one installation is malformed or unavailable.

## Security and limits

- Manifest directories are caller-selected or derived from the conventional OS location. They are not an authorization grant to read project files.
- The module does not execute the discovered editor binary.
- The module does not prove that the installation can start, that its toolchain is installed, or that a particular project is compatible.
- File identity checks and no-follow opens reduce symlink and replacement risks, but this utility is not an OS sandbox or a race-free security boundary.
- Project access remains separately scoped to user-approved project roots through the future authenticated local companion.
- Build/test execution and Blueprint or `.uasset` editing require separate allowlisted process controls and Unreal Editor integration. They are not implemented by engine discovery.

## Next verification gate

Before an installation can be marked runnable or verified, the local companion must invoke only the discovered, allowlisted editor executable with a typed, fixed argument schema, bounded execution time and logs, explicit user-granted capability, and no shell interpolation. A subsequent validation step must test the actual engine process and a controlled project build. Those gates remain future work.

Each result includes `sourcePath` and `sourceKind` (`legacy_manifest` or `v2_installation_journal`) so the origin is not mislabeled.

## Project EngineAssociation lookup

`resolveUnrealEngineAssociation(association, installations)` maps a project's version-style `EngineAssociation` to detected installations. Major/minor associations such as `5.5` may be ambiguous when multiple patch builds are installed; exact patch associations narrow the result. GUID-based source-build associations remain unmatched until a source-build registry is implemented.

A match is only a candidate engine selection. It does not establish project compatibility or successful compilation.

## Composed capability report

`buildUnrealCapabilityReport()` combines a project-discovery result with an engine-discovery result. It reports project kind and inventory counts, the number of installation locations scanned, detected installations, project `EngineAssociation` resolution, and explicit implementation states for the local companion, Editor automation, C++ builds, Blueprint/asset authoring, play-testing, profiling, and packaging.

The report deliberately uses `none_found_in_scanned_locations` rather than claiming no engine is installed when a scan returns no results. It does not mark a detected editor binary as runnable, authorized, or verified. The future companion must supply those states only from authenticated capability grants and observed execution evidence.

`buildDefaultUnrealCapabilityReport({ hostPlatform, project })` is the higher-level entry point when a caller wants project inventory, conventional engine discovery, scanned-location count, association resolution, and implementation boundaries in one result. It preserves warnings for inaccessible default locations rather than treating them as proof that no engine is installed.
