# Axiom Universal Museum Atrium: Reference-Locked Visual Baseline

**Reference asset:** Library file \`Axiom Universal Museum Atrium.png\` (user-approved concept image).  
**Acceptance status:** Strict target; implementation is not yet visually accepted.

## Composition and architectural identity

Reproduce the reference's broad cinematic lobby view: a grand glass-and-steel atrium, curved multi-level galleries and balcony walkways, a dramatic starfield/space ceiling, a glossy reflective floor, and a central circular plaza. The suspended illuminated Earth and its orbital rings are the dominant focal point. Keep the camera height, horizon, object scale, and visual balance aligned to the reference.

## Signature exhibits that must remain recognizable

- A detailed, illuminated Earth globe with visible continents and cloud/atmosphere treatment, suspended at the center.
- A central dinosaur skeleton on a raised landscaped circular platform.
- A suspended vintage propeller aircraft in the upper-left gallery volume.
- A space shuttle/orbiter and launch vehicle in the upper-right volume.
- A fossil skull exhibit in the left foreground.
- A large amethyst geode and crystal cluster in the right foreground.
- A substantial aquarium with marine life in the right midground.
- Distinct gallery portals/signage for Aviation & Space, Natural History, Science & Physics, and Gems & Minerals.
- Visitor figures at believable human scale, with the parent-and-child pair in the foreground as a key scale/composition cue.
- Subtle planting, architectural lighting, reflections, railings, and detailed wayfinding.

## Interface composition

Preserve the reference's placement and hierarchy: AXIOM / UNIVERSAL MUSEUM branding upper-left; vertical gallery navigation on the left; welcome/guide panel upper-right; museum map lower-left; primary actions centered along the bottom; museum highlight card lower-right. Use dark translucent glass panels, crisp white typography, restrained cyan/blue edge lighting, and warm accent details.

## Implementation and visual acceptance

- This is a renderer-backed 3D environment, not a static image, video, or image used as a scene background.
- Use actual navigable geometry, coherent material response, lighting, depth, interaction, and accessible alternate navigation.
- Compare runtime screenshots against the reference at matched aspect ratio and camera pose. Track architecture, focal-object silhouette, object placement/scale, lighting, materials, color, visual density, interface placement, and typography separately.
- Preserve the reference's signature composition before adding optional galleries or decorative features.
- The prototype's low-detail procedural geometry is scaffolding only. It does not satisfy the final visual bar.
- Photorealistic assets must have documented provenance and rights. Use scanned or licensed assets where available, otherwise high-quality physically based assets and scientifically constrained reconstructions with accurate labels.
- Test close, medium, and wide views, desktop and mobile, interaction, accessibility, and performance. Any materially different visual design requires the user's approval.

## Current state

The initial /museum route uses a custom WebGL renderer and procedural geometry to establish a live 3D atrium foundation with pointer-look and zoom. It is intentionally an early prototype. It does not yet reproduce the reference's photorealistic fidelity, visitor characters, detailed Earth textures, realistic dinosaur, aircraft, shuttle, crystal, aquarium, or complete guided-tour functionality. Those are explicit remaining acceptance items, not completed features.
