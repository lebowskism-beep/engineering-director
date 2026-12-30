# Axiom creative production integrations: GIMP and Blender

**Status:** approved product requirement and implementation specification. This document does not claim that either application is already connected or installed.

## Decision

Axiom must support two optional, local-first creative-production tools:

- **GIMP** for raster image creation and editing, compositing, retouching, masks, and texture preparation.
- **Blender** for 3D modeling, sculpting, materials, UVs, lighting, animation, rendering, compositing, and video editing.

Both are free/open-source applications. GIMP is GPL-3.0-or-later; Blender is GPL-2.0-or-later for its core, with component-specific licenses. Their official licensing pages confirm users may use them for any purpose and retain rights to their own artwork. See https://www.gimp.org/docs/userfaq.html and https://www.blender.org/about/license/.

Do not bundle, redistribute, or modify either application without a separate license and distribution review. Prefer detecting a user-installed official build and linking to the official download page when absent. Never imply installation has happened unless verified.

## User-facing outcomes

Axiom should be able to:
- Create or edit images and deliver editable native GIMP project files when supported, plus exported PNG/JPEG/WebP assets.
- Create and modify Blender scenes and deliver editable .blend files plus requested renders, animation, and interchange formats such as glTF/GLB, OBJ, and FBX when the installed Blender version supports them.
- Generate game-ready assets: meshes, UV layouts, materials, texture maps, thumbnails, turntables, and documented export settings.
- Use GIMP and Blender in one pipeline, e.g. create texture maps, apply them to a Blender material, render previews, inspect results, revise, and package all source assets.
- Explain which parts are editable source and which are flattened/exported output.

## Integration architecture

Axiom's hosted web application cannot directly launch or inspect desktop programs on a user's computer. Desktop access must be provided by an explicit, authenticated local companion/worker (or an equivalent approved desktop execution host). Do not attempt to launch desktop applications from Vercel/server-side routes.

The local companion must:
1. Register the machine and expose a narrow, authenticated capability contract to Axiom.
2. Detect installed application executable paths and versions without scanning unrelated personal files.
3. Advertise capabilities only after checking the actual installed version and executable.
4. Run approved, versioned task templates with structured arguments. Never interpolate model-produced text into a shell command.
5. Use an isolated per-task workspace, strict input/output path allowlists, resource/time limits, process cancellation, and bounded logs.
6. Require user approval before installation, destructive edits, overwriting existing project files, network access, or actions outside the task workspace.
7. Return output manifests with relative paths, byte sizes, SHA-256 digests, application/version, command/template identifier, exit status, timestamps, and validation evidence.
8. Never expose credentials or arbitrary local filesystem contents to model context.

No arbitrary shell, unrestricted filesystem, persistent background process, or silent network access is granted to the model. Desktop UI/computer-use control is a separate opt-in capability; prefer deterministic native scripting/CLI for reproducible work.

## Application adapters

### Blender adapter

Prefer the installed Blender executable in background mode with a generated, reviewed Python script or a packaged, versioned script template. Use Blender's Python API for scene construction, geometry, materials, cameras, lighting, rendering, export, and validation. Preserve the .blend source file. Capture Blender version, render settings, warnings, and output manifest.

A task is not complete merely because Blender exits zero. Reopen the saved .blend in a fresh Blender process, run structural checks, render a preview, validate expected files and non-zero sizes, and inspect image dimensions/format. For animation, verify frame range and render representative frames or the full requested output as acceptance requires.

### GIMP adapter

Prefer GIMP's supported non-interactive console/batch and scripting interfaces for deterministic image operations. Detect the installed GIMP major/minor version and available interpreter/procedure names before choosing an adapter. Do not assume a specific plug-in, Python interpreter, or batch procedure exists across all GIMP versions.

Preserve layered/editable source when the requested operation supports it (e.g. XCF), export requested flattened formats, and validate output dimensions, color mode/profile where relevant, alpha behavior, file integrity, and expected layer structure. For operations unavailable through the installed scripting interface, request explicit opt-in to desktop UI control or explain the limitation.

## Combined asset pipeline

Support a durable project manifest linking source scene, source image, textures, exports, previews, and dependencies. Blender material references must resolve to packaged texture paths; no accidental references to temporary directories. Reopen the scene from the packaged project root and verify that assets remain linked. Include a README with application versions, reproduction steps, export settings, and known limitations.

## Safety, privacy, and cost

- Local processing is the default. No paid inference or hosted rendering is introduced by these integrations.
- GIMP and Blender can run without an Axiom model call for deterministic operations.
- Do not upload source artwork, project files, screenshots, or textures to external services unless the user explicitly authorizes it.
- Treat imported project files, scripts, add-ons, textures, and embedded metadata as untrusted input.
- Run untrusted scripts/add-ons only in an isolated environment with no secrets and no network by default.
- Do not install community add-ons automatically. Check provenance, license, compatibility, and required permissions first.
- Preserve the user's source files; write outputs to a new task workspace unless overwrite is explicitly approved.

## Acceptance gates

1. **Discovery:** report installed/missing status and exact version for each application, without claiming availability based on a guessed path.
2. **Blender smoke test:** create a simple scene from a deterministic script, save .blend, render a PNG, reopen the .blend in a fresh process, and verify the render and scene objects.
3. **GIMP smoke test:** create or transform a synthetic image through the installed supported batch interface, preserve an editable project if supported, export PNG, and verify dimensions, alpha, and file integrity.
4. **Round-trip:** package a Blender scene with a GIMP-produced texture, reopen the scene from the package root, render it, and verify all dependencies resolve.
5. **Recovery:** test process timeout, cancellation, malformed script, missing executable, unsupported version, and insufficient disk space without corrupting source files.
6. **Provenance:** record exact app versions, template/script hashes, output hashes, measured bytes, logs, and validation results.
7. **First-use acceptance:** run the actual user-requested workflow in the declared target environment. Compilation, a successful process exit, or a mock adapter is not delivery evidence.

Until these gates pass on a real supported desktop environment, mark the integrations **specified / not yet end-to-end verified**.
