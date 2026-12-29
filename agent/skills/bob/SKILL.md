---
name: bob
description: Create and revise procedural 3D models with Bob through the isolated bob_model tool. Use for product models, props, architecture, game assets, and printable solids.
---

# Apprentice 3D modeling with Bob

Use `bob_spec` to retrieve exact syntax for unfamiliar or advanced topics, then use `bob_model` for actual modeling. Do not pretend a script or a written plan is a rendered model.

## Workflow

1. Establish the intended object, approximate dimensions, units, target use, required parts, and export needs. Ask a concise question only when a missing detail materially changes the geometry.
2. Use `bob_spec` for any unfamiliar command or feature instead of guessing its syntax. Write a short Bob `.pipe` script. Prefer explicit part names, dimensions in metres unless the user specifies otherwise, and separate named parts for distinct materials.
3. Call `bob_model` with the selected repository and the script. Set `requireWatertight=true` for a model intended for 3D printing; leave it false for ordinary visual/game models unless the user requests closed solids.
4. Read every part diagnostic and warning. Check dimensions and bounding boxes against the requested design. Do not treat a successful process exit as proof that the geometry is correct.
5. Inspect the returned PNG preview. If proportions, composition, materials, or geometry are wrong, revise the original script and call `bob_model` again.
6. Deliver the GLB, PNG preview, and editable `.pipe` attachment. State actual measured dimensions, units, part count, watertight status, file sizes, and any limitations.

## Basic Bob syntax

A simple three-part lamp example:

```text
base = cyl(0.35, 0.08, segs=48) | bevel(all, 0.02, segs=3) | mat(color="#8b929a", metallic=0.8, roughness=0.28)
stem = cyl(0.04, 0.60, segs=32) | move(0, 0, 0.32) | mat(color="#8b929a", metallic=0.8, roughness=0.28)
shade = cone(0.16, 0.32, 0.30, segs=48) | move(0, 0, 0.70) | mat(color="#e6c77a", roughness=0.42)
light("area", at=(-1.5,-2,2.5), look=(0,0,0.4), power=180, size=1.2)
camera((2.0,-2.8,1.7), (0,0,0.4), fov=38)
```

Use `mat(color="#hex")` for explicit colours. The basic modeling language includes boxes, cylinders, cones, spheres, tori, revolve, extrude, tubes, sweeps, lofts, booleans, bevel, shell, subdivision, arrays, transforms, materials, lights and cameras.

## Important limits

- Bob is a procedural solid modeler and renderer, not a general-purpose sculpting tool.
- The current Apprentice tool uses Bob 1.3.3, pinned to source commit `7534cf796d80b7f8e25a39d527825c07d521bb35` and a verified binary SHA-256.
- Each model call runs in a fresh isolated microVM with network denied, no credentials, one vCPU, 2 GB RAM, a 120-second session cap, a 100-KB script limit, and a 2.2-MB combined artifact limit.
- The preview is 400x300. It is for iteration, not a final high-resolution marketing render.
- The tool returns GLB, PNG and source script attachments. It does not commit files to GitHub or deploy them.
- The Bob sandbox uses only the connected Vercel Hobby team's included allowance. If that allowance is exhausted, stop and report the quota block; never enable a paid provider or metered fallback.
- For printable geometry, require watertight solids and inspect part dimensions. A watertight check does not prove the design is mechanically suitable or safe to manufacture.
