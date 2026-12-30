# Universal Museum Natural-Language Destination and Wayfinding

## Visitor contract

A visitor can express a destination in ordinary language by text or, when speech input is available, voice. Examples:
- "Take me to the aviation exhibit about aerobatics."
- "Let's go to the Fabergé egg exhibit."
- "Let's see the Egyptology exhibit."
- "Show me the next room."
- "Take me back to the atrium."

The system resolves intent to a stable exhibit or place ID, not merely a category label. It then computes a route through the actual museum spatial graph and moves the visitor to the destination using their chosen navigation mode. It must preserve the visitor's accessibility preferences and never route through inaccessible or closed spaces.

## Resolution pipeline

1. Capture a text transcript or typed request. Speech recognition is a separate input adapter and must disclose when unavailable.
2. Normalize punctuation, accents, spelling variants, language and common aliases while retaining the original request.
3. Resolve entity intent against the published collection and place index: exhibit, object, gallery, room, wing, floor, facility, event or route.
4. Rank candidates using exact title, aliases, object/collection relationships, context and visitor's current location.
5. If confidence is high and the target is unambiguous, resolve directly. If multiple targets are plausible, ask one short disambiguating question and show the likely choices.
6. Check publication status, visitor access, opening/closure state, content restrictions and route accessibility.
7. Find a valid route through the spatial graph and select a suitable navigation mode: walk, guided route, accessible route, teleport/instant travel or overview.
8. Animate or execute travel, announce arrival, and focus the destination exhibit with its visitor interface.
9. Preserve route history so "back", "next room", "continue the tour" and "return to the atrium" work predictably.

## Spatial and destination records

Every real destination needs a stable ID, parent wing/room, spatial anchor or transform, entry/arrival pose, route graph node, access constraints, display name, aliases, language labels, publication status and links to the canonical collection/exhibit records. A destination without a valid spatial anchor is not navigable.

An exhibit may contain multiple points of interest, such as object cases, aircraft viewing areas, interactive stations, labels and accessible listening points. Visitors should be able to request a specific object inside an exhibit.

## Status honesty

- **open:** published, accessible and backed by a validated destination anchor.
- **preview:** navigable preview with clear disclosure of missing or simulated content.
- **planned:** no visitor-facing arrival claim. The assistant may offer the nearest open related gallery or disclose that the requested exhibit is not yet available.
- **closed/restricted:** explain the restriction and offer an allowed alternative.
- **unavailable:** no valid route or asset; never teleport to an unrelated generic scene and claim success.

The current destination registry contains three requested examples as planned waypoints. It is an early navigation scaffold, not proof that the Aerobatics, Fabergé or Egyptology exhibits exist. Until a real gallery is built, the interface must explicitly say that only a wing arrival preview is available. Do not label a camera reposition as a completed visit to an exhibit.

## Accessibility and control

- Text and voice must resolve through the same destination index.
- Keyboard, switch, touch, controller and screen-reader users receive equivalent navigation.
- Provide optional teleport/instant travel for visitors who cannot or do not wish to use continuous movement.
- Respect reduced motion, seated mode, mobility settings, route width, ramps, elevators and rest points.
- Announce travel start, progress when useful, arrival and failure without flooding assistive technology.
- Never require speech, 3D, color, hover, precise gesture or fast reaction.
- Voice capture is opt-in and must show recording state. Do not retain audio or transcripts beyond the declared privacy policy.
- Keep ordinary chat available: visitors may ask questions, refine a destination or change intent mid-route.

## Acceptance tests

Test paraphrases, accents/diacritics, misspellings, ambiguous names, multilingual aliases, follow-up context, unknown destinations, planned/closed exhibits, route obstructions, accessible routes, reduced motion and low-performance devices. Verify that successful navigation lands at the correct spatial anchor and opens the correct exhibit, not just that a status message changes.

The three requested examples must pass against published exhibits before being called complete. The current prototype tests only their alias resolution and planned wing-waypoint preview.
