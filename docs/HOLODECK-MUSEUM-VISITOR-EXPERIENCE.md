# Universal Museum Visitor Experience: Navigate, Explore, Tour and Converse

## Product promise

The Universal Museum is an explorable digital institution. A visitor can arrive in a browser, understand where they are, reach any available destination quickly, independently explore the complete published museum, join a narrated tour, or hold a natural conversation with a knowledgeable museum guide.

The experience combines cinematic spatial presentation with trustworthy scholarship, authentic collection records, realistic exhibits and transparent scientific/interpretive models. It must remain easy to use for a first-time visitor.

## Four equal visitor modes

### 1. Find a destination and teleport

Provide persistent, easy-to-find browser navigation:
- Search across published wings, floors, galleries, rooms, exhibits, objects, people, periods, topics and facilities.
- Browse a complete museum directory and interactive floor/campus map.
- Organize results hierarchically: museum > wing > floor > gallery > room > exhibit > object/point of interest.
- Offer direct destination selection from search results, directory, map, exhibit links, tour stops and conversational responses.
- Provide an explicit **Go / Teleport** action. Teleport to the actual validated spatial anchor and arrival pose for the selected destination, then open or focus its exhibit context.
- Offer optional animated travel, guided walking and overview routes, but never force continuous navigation when instant travel is easier.
- Preserve current location, recent destinations, back/forward history, return-to-atrium and next/previous room.
- Keep navigation available on desktop and mobile browser layouts. It must not depend on VR, a game controller, voice, hover or precise 3D movement.

The directory and map are the dependable navigation layer. The 3D world is an additional spatial way to explore, not a gate to basic access.

### 2. Browse independently

Visitors may ignore tours and explore at their own pace:
- Walk, look around, teleport, use map/directory, jump to linked exhibits and return to previous locations.
- Inspect exhibits and objects with useful controls: rotate, zoom, compare, open cutaways, explore details, read/listen, inspect sources and discover related collections.
- Keep optional interface panels contextual and collapsible so the architecture remains visible.
- Offer clear orientation, location breadcrumbs, room/wing identity, map position and accessible exits.
- Allow visitors to ask the guide a question at any point without losing their place.
- Preserve a stable route/location state when opening chat, reading sources or switching between 3D and accessible 2D presentation.

### 3. Curated narrated tours

Offer a curated tour catalog, not one generic guided-tour button. Tour types may include:
- Signature highlights / first visit.
- Short visits (for example 10, 20 or 30 minutes).
- Deep scholarly tours.
- Family and young explorer tours.
- Natural history, dinosaurs and evolution.
- Gems, minerals and crystallography.
- Aviation, aerobatics and spaceflight.
- Ancient Egypt and archaeology.
- Art, world cultures and human civilization.
- Science experiments and engineering.
- Cross-disciplinary thematic journeys.
- Rotating temporary exhibitions and current research.

Each tour has a curator/editor, title, purpose, intended audience, estimated duration, difficulty/depth, language, accessible alternatives, narration/transcript, ordered destination IDs, stop-level learning objectives, source references and version. Tour content must be reviewed and tied to the actual published exhibits.

Tour controls: preview, start, pause, resume, replay, skip, previous stop, next stop, change narration speed where supported, switch between narration and text, open transcript/captions, ask the guide, teleport to the current stop, exit tour and resume independent browsing. Visitors remain in control and can leave at any time.

Narration must not require sound. Provide readable transcripts/captions and text-first equivalent. Optional browser/device speech synthesis may be used only when available and disclosed; do not add paid voice services or metered inference. Distinguish human-recorded narration, generated narration and text-to-speech. Never imply a generated voice is a real curator.

A tour is a real route through published destinations. Before starting and at each stop, validate destination availability and accessible route/teleport anchor. If a stop becomes unavailable, explain and offer an appropriate alternative without silently substituting unrelated content.

### 4. Interactive conversational Museum guide

The Museum includes an always-available conversational guide integrated with the visitor experience. This is a core capability, not a decorative chatbot.

The visitor can ask questions such as:
- "What am I looking at?"
- "Explain how this aircraft performs aerobatics."
- "How did this crystal form?"
- "What makes this specimen unusual?"
- "Tell me the history behind this object."
- "How do we know this?"
- "What's the difference between this reconstruction and the original artifact?"
- "Can you explain that for a child?"
- "Go deeper. Show me the evidence."
- "What should I see next?"
- "Tell me about the museum itself."
- "Why was this museum organized this way?"
- "Can you make me a tour about ancient engineering and modern aerospace?"

The guide must:
- Know the visitor's current published wing, gallery, room, exhibit, object and tour stop, using stable IDs and verified context.
- Explain exhibits at progressive depths: quick overview, beginner-friendly, family/young learner, detailed, scholarly/research.
- Discuss collection history, provenance, materials, methods, cultural context, conservation, interpretation, competing explanations and uncertainty.
- Answer questions about the Museum's mission, architecture, collections, curatorial methods, accessibility, research, programs and navigation.
- Handle multi-turn follow-ups and retain relevant conversational context for the active visit.
- Ask concise clarification when a reference is ambiguous.
- Suggest related exhibits and offer to teleport there, without hijacking the visitor's current activity.
- Help create or select a tour based on expressed interests, available published exhibits, time and accessibility preferences.
- Support typed interaction first; voice input/output is optional, opt-in and privacy-transparent.
- Work from the same trusted exhibit records and source graph used by labels and tours. The guide must not invent artifacts, dates, quotes, discoveries, citations, curatorial positions or live data.
- Distinguish established facts, scholarly consensus, contested interpretations, hypotheses, simulations, reconstructions and unknowns.
- Cite or visibly link sources for substantive factual answers and make it easy to inspect the evidence.
- State when the museum's current collection does not contain the answer, then offer reliable next steps rather than fabricating.
- Respect cultural sensitivity, privacy, age-appropriate presentation and safeguarding.

The conversational guide should be contextual, not trapped inside an exhibit. It can discuss the whole institution, help visitors orient themselves, answer general questions, and connect topics across disciplines. It must not imply a human curator is currently present unless a real person is.

## Visitor interface and browser accessibility

The browser shell should provide persistent access to:
- Museum home/atrium.
- Search and full directory.
- Map/floors.
- Current location and breadcrumbs.
- Tour catalog and active tour controls.
- Conversational guide.
- Accessibility and display preferences.
- Help and visitor services.

Use responsive layouts and a clear compact mobile navigation. Avoid crowding the 3D view. Provide a text-first directory/map path that works if WebGL is unavailable or disabled. The essential museum experience must remain usable without a powerful GPU.

Support keyboard-only operation, semantic controls, screen readers, focus management, high contrast, scalable text, reduced motion, captions/transcripts, audio description, touch targets and multilingual-ready labels. Do not make hover, color, sound, voice or continuous locomotion the only way to access information or complete a task. Guest browsing should not require an account.

## Content, spatial and service architecture

Keep the visitor experience backed by canonical records:
- Destination index: stable ID, aliases, language labels, parent hierarchy, publication/open status, spatial anchor, arrival pose, accessible route/teleport availability.
- Exhibit and collection records: object identifiers, descriptions, claims, sources, provenance, rights, cultural protocols, accessibility equivalents, media and version history.
- Tour records: itinerary, stop IDs, narration/transcript, duration, learning objectives, audience, citations, version and review status.
- Conversation context: active location, selected exhibit/object, current tour and relevant visitor preferences. Minimize stored personal data; make retention transparent and controllable.
- Navigation service: search, entity resolution, route planning, teleport validation, history and status.
- Guide service: grounded retrieval from approved museum knowledge, claim/source links, contextual dialogue and safe refusal/uncertainty behavior.
- Narration service: approved scripts, transcripts/captions, optional device/browser speech, language and voice metadata.
- Analytics: aggregate operational/quality signals only where appropriate; avoid unnecessary tracking, especially for children.

The destination index, map, tour itinerary, exhibit page and conversational guide must reference the same stable IDs. Do not create separate inconsistent representations of the same object or place.

## Truthful availability states

A wing or exhibit is teleportable as an actual visit only when its published destination, rendered content, spatial anchor and access path have passed acceptance. Distinguish planned, preview, published/open, temporarily closed, restricted and unavailable. A camera pose change to an approximate coordinate is not a completed teleport to a real exhibit.

Tours may be listed as planned or preview, but may not be represented as curated/published until the itinerary, narration, source references, accessible alternatives and destination anchors have been reviewed.

The guide may answer from approved institutional content even when the visitor is not physically inside the exhibit, but it must identify when a related exhibit is planned rather than open.

## Acceptance gates

1. A first-time visitor can use a normal browser without an account, find a published exhibit, teleport to its verified anchor, inspect it, return to the atrium and navigate to another destination.
2. The complete published museum can be browsed from directory/map without relying on the 3D scene.
3. A visitor can select, start, pause, resume, skip, leave and rejoin a narrated tour; narration has equivalent transcript/caption access.
4. The visitor can ask contextual and institution-wide questions, receive grounded answers with inspectable sources, ask follow-ups and request a related destination.
5. Tour and guide context remains synchronized with actual visitor location and published exhibit IDs.
6. Unknown, ambiguous, planned, closed, inaccessible and unavailable destinations produce honest, useful outcomes.
7. Keyboard, screen-reader, mobile, reduced-motion, low-bandwidth and no-WebGL paths are tested.
8. The experience is exercised end-to-end on exact commit and packaged build. Capture browser evidence, navigation destinations, tour state transitions, source traces, accessibility results, performance and known limitations.

A design document or chatbot mock is not implementation. A destination registry is not a built exhibit. A successful text response is not proof of source grounding. Require observed end-to-end evidence before declaring each capability complete.
