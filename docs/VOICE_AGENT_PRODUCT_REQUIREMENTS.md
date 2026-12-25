# Voice-first agent and capability parity requirements

Status: Product requirement accepted. Android hosted real-time voice and an initial local turn-based voice-to-agent path are implemented behind explicit configuration; full product acceptance and physical-device verification remain incomplete.

## Product outcome

Engineering Director must be usable as a natural-speech AI agent. A user can speak an outcome in ordinary language, in a conversational tone, and the agent can understand the request, plan the work, use the platform's available capabilities, and carry the task through to completion with appropriate progress updates and approval gates.

Voice is a first-class interaction surface for the same agent. It is not a separate assistant with a smaller tool set, weaker reasoning, shorter context, or a different permission model.

## Core requirements

### 1. Full capability parity

- Voice and text clients connect to the same authenticated agent/session backend.
- Spoken requests can invoke the same authorized capabilities available to typed requests: repository inspection, planning, file creation and editing, terminal execution, tests, debugging, code review, workspace operations, model selection, and future tools.
- The agent may choose and sequence available tools to accomplish the user's requested outcome. It should not require the user to name internal tools or prescribe implementation steps.
- Long-running work continues independently of the live audio connection. Disconnecting, changing devices, or switching to text must not silently discard the task.
- The user can inspect what the agent is doing, receive progress and completion notifications, and resume the same task in text or voice.
- Capability availability is determined by authorization, policy, workspace state, and provider support, not by whether the request arrived as speech or text.

### 2. Natural voice interaction

- Support low-latency streaming speech input and streaming speech output.
- Support natural conversational delivery, including pauses, emphasis, appropriate prosody, and configurable speaking pace.
- Provide a broad selectable voice library, with distinct voice identities and clear previews. Voice choices should cover varied vocal characteristics and styles without making unsupported claims about voice identity.
- Allow users to change voice and speaking preferences without losing session state.
- Support interruption/barge-in: the user can interrupt speech, correct the agent, ask a follow-up, or stop spoken output without corrupting the underlying task.
- Distinguish listening, thinking, tool execution, waiting for approval, speaking, and completed/failed states.
- Provide a reliable text transcript and accessible controls. Voice must never be the only way to understand or control an operation.
- Preserve a bounded recent text transcript in device secure storage, scoped to the active tenant and agent session. Do not persist raw microphone audio in the Android client.
- On a later voice connection, restore the transcript as bounded user and assistant history in the Live session's startup input, and include it as context for delegated agent requests. Treat transcript text as untrusted conversational content, not system instructions.
- Persist the latest delegated-task progress/approval/completion state as explicitly labeled, bounded last-known context alongside the transcript. Refresh it while the agent stream continues even if voice disconnects. A reconnect must distinguish last-known status from live authoritative task state and must not claim completion without a settled result.
- While a voice session is connected, send task-status updates as session-wide session.thinking.append context (delegation_id: null) so they remain available to the current conversation even when the task began in an earlier voice session.
- Starting a new chat clears the prior local transcript cache. Server-side agent session history remains governed by the agent session's own retention and access controls.
- Handle noisy audio, silence, partial utterances, recognition uncertainty, and connection loss explicitly. Confirm consequentially ambiguous instructions before acting.

### 2A. Conversational agent behavior and background delegation

The voice experience should meet the interaction pattern demonstrated by Meta Muse Realtime Voice, without requiring Engineering Director to use Meta's model or surrender its own agent, policies, tools, or identity.

- The realtime voice model owns the live conversational turn-taking: it listens, responds with low latency, handles natural pauses, and accepts interruptions without requiring a wake phrase or rigid command syntax during an explicitly started session.
- The voice conversation remains available while delegated work runs. A long-running task must not freeze the microphone, block follow-up questions, or force the user to wait silently for completion.
- Delegated work runs through the same authenticated Engineering Director agent and capability policy used by text. The voice layer is a conversational interface, not a privileged alternate execution path.
- Progress events from the agent are supplied quietly as context to the voice model. The voice model can answer questions such as "How is that going?" accurately, without inventing progress or interrupting the user with unsolicited status narration.
- When work completes, the authoritative result is returned to the same voice conversation and summarized naturally. If voice disconnects, the task remains durable and its result remains available in the workspace.
- Follow-up requests received while a task is active must remain conversationally responsive. Backend work may be queued or independently scheduled according to session concurrency guarantees, but the voice model must accurately describe whether a task is queued, running, waiting for approval, completed, or failed.
- Interrupting speech stops or replaces the current spoken response. It does not silently cancel a backend task. Task cancellation is a separate, explicit action and must be confirmed by the agent runtime.
- The voice experience should support voice-only, transcript-plus-controls, and optional expressive avatar presentation. An avatar is presentation, not a prerequisite for useful voice interaction.
- The user can choose voice/persona and speaking preferences. These preferences must not weaken system policy or change tool permissions.

Acceptance criteria:
- Ask the agent to perform a task that takes longer than a normal conversational turn. The user can ask a follow-up while the task continues.
- Ask "How is that going?" during execution. The spoken answer must be based on actual agent progress events.
- Interrupt the assistant mid-sentence. Audio playback stops promptly, the new user turn is accepted, and the underlying task remains unchanged unless separately cancelled.
- Complete a delegated task after the voice connection is closed. The workspace still shows its authoritative result, and a later session can recover the conversation/task context.
- Requests that require approval continue to use the existing explicit approval UI and server-side authorization rules.

### 3. No arbitrary tiny context or interaction caps

- Do not impose arbitrary product-level message counts, short conversation windows, or small fixed context ceilings when the selected model/provider supports more.
- Read and respect each model's verified context-window and output limits. Never advertise a context size larger than the active model actually supports.
- Build context assembly from the active conversation, relevant project files, repository structure, durable task state, user-approved memory, and retrieved evidence.
- Use hierarchical project indexing and retrieval so large repositories and long histories remain usable without blindly placing every byte into every prompt.
- When compaction is necessary, preserve decisions, constraints, task state, changed files, test evidence, unresolved questions, and source references. Do not silently discard critical context.
- Keep durable task and execution state outside the model context. A context reset or model switch must not erase the work record.
- Make context use and any truncation/compaction visible when material. Preserve access to the underlying transcript and source artifacts.
- Model/provider limits, rate limits, quotas, and infrastructure constraints must be represented accurately and surfaced before or when they affect the user. Do not disguise provider limits as arbitrary Engineering Director limits.

### 4. Model and voice provider flexibility

- Use provider-neutral interfaces for speech recognition, speech synthesis, and realtime audio/model sessions.
- Support multiple model providers and model families where technically and contractually available.
- Allow voice choice to be independent of reasoning-model choice where the providers permit it.
- Maintain a capability registry so the agent knows which tools, modalities, and model features are actually available in the current session.
- Handle provider outages, rate limits, and model fallback without losing the durable task or falsely claiming that an operation completed.
- Keep provider credentials server-side or in a secure user-controlled credential store. Never expose secrets to the model transcript, client logs, or execution workspace.

### 5. Agent autonomy with safety and user control

- The user describes the desired outcome; the agent determines a plan and selects appropriate tools.
- The agent can execute multi-step work, verify results, detect failures, recover where safe, and report evidence rather than merely generating instructions.
- Existing approval requirements remain in force for consequential actions, including destructive operations, external publication/deployment, spending, permission changes, and other policy-defined actions.
- Voice input does not bypass authentication, tenant isolation, workspace boundaries, tool authorization, command controls, or approval gates.
- Provide clear spoken and visible confirmation for actions that require approval. Never treat an ambiguous utterance or background audio as consent.
- Support stop, cancel, pause, and handoff controls. Cancellation must be propagated to the underlying operation where supported, with truthful reporting when a remote operation cannot be stopped immediately.

## Architecture direction

1. **Shared agent session:** Web, Android, and voice clients use the same session identity, transcript, task records, authorization checks, and tool orchestration.
2. **Voice transport layer:** A replaceable realtime audio transport handles microphone input, streaming transcription or audio-model input, synthesized audio, interruption, and connection recovery.
3. **Speech provider interfaces:** Separate recognition and synthesis adapters from the agent core. A realtime speech/model provider may implement both, but the platform must not depend on one vendor-specific voice stack.
4. **Capability registry:** The agent receives a verified description of the tools and modalities enabled for the current user, tenant, workspace, and model.
5. **Durable task execution:** Long-running operations and their outputs are stored independently of the audio socket and model context, with resumable status and evidence.
6. **Context service:** Assemble model-specific context from live session state, indexed project content, durable decisions, and retrieved sources. Compaction must be loss-aware and testable.
7. **Voice preferences:** Store the selected voice and speech settings as user preferences, with safe defaults and no coupling to workspace permissions.

## Acceptance criteria

- A user can start a task by speaking naturally and complete it without switching to text solely because the voice interface lacks a tool.
- A spoken request to create or modify a project artifact follows the same planning, approval, execution, and verification path as the equivalent typed request.
- The user can interrupt the agent, correct it, and continue without losing the task or corrupting the transcript.
- The user can choose among a substantial catalog of distinct voices and preview them before selecting one.
- A voice session can disconnect and later resume the same durable agent session and any supported in-progress task.
- A long-running task can outlive the realtime audio connection and continue to report durable progress.
- Large project context is handled through verified model limits, retrieval, indexing, and durable state rather than a hard-coded tiny conversation limit.
- Context compaction preserves tested task-critical state and provides traceability to source files and prior decisions.
- Provider limits and product quotas are explicit, accurate, and not presented as unlimited service.
- Voice and text requests enforce identical tenant, workspace, tool, and approval policies.
- Automated tests cover interruption, partial/uncertain recognition, reconnect, task resumption, provider failure, context compaction, and capability parity.
- End-to-end tests prove at least one real voice-initiated multi-step software task through completion in a controlled environment before public release.

## Explicit non-goals and claims to avoid

- Do not promise infinite context, infinite compute, or unlimited third-party provider usage.
- Do not create a voice-only agent with a separate or reduced tool implementation.
- Do not claim natural speech quality, broad voice availability, or low latency until measured with real providers and representative devices.
- Do not silently truncate conversation or project context.
- Do not allow speech recognition uncertainty to authorize consequential actions.
- Do not make voice support a prerequisite for the first safe text-based release, but design the shared session and capability architecture so voice can be added without rebuilding the agent core.

## Delivery sequence

1. Finalize shared session, durable task, capability registry, and context-service contracts.
2. Select and benchmark speech/realtime providers for latency, naturalness, voice catalog breadth, streaming reliability, pricing, privacy, and platform support.
3. Implement provider-neutral audio transport and user voice preferences.
4. Add interruption, reconnect, transcript synchronization, and long-running task handoff.
5. Verify voice/text capability parity using the same multi-step task suite.
6. Run accessibility, privacy, security, load, and cost tests before public enablement.


## 6. Native device control by voice

Voice must be able to operate supported device capabilities, not merely answer questions about them. Device control is a first-class capability domain alongside software-development tools.

- The Android client exposes a versioned, typed device-capability bridge to the authenticated agent. The bridge reports only capabilities actually available on that device, OS version, app state, granted permissions, and current restrictions.
- The agent may select and sequence available device actions to fulfil a natural-language request, including opening apps and destinations, navigating supported app intents, searching or viewing user-selected content, managing reminders and alarms where authorized, controlling media, and opening system settings panels.
- Use official Android APIs, intents, app links, and documented platform integrations first. Use AccessibilityService only as an optional, separately explained and explicitly user-enabled capability for workflows that cannot be supported through safer APIs. Never silently enable it or imply unrestricted control over every app.
- Respect Android permission prompts, background-execution limits, lock-screen protections, battery restrictions, and OS-version differences. If an action requires user interaction or cannot be performed by the OS, guide the user to the exact system surface instead of pretending it succeeded.
- Device capabilities are least-privilege and individually scoped. The agent must not gain broad contacts, messages, microphone, camera, location, files, notification, or accessibility access merely because voice is enabled.
- Consequential actions such as sending messages, placing calls, sharing location, deleting content, purchasing, changing security settings, or granting permissions require clear confirmation at the point of action. Ambiguous speech and background audio are never consent.
- Support visible and audible action previews, cancellation, action results, and an auditable history. Report whether an action completed, was blocked, needs permission, or was handed off to the user.
- Device control must remain separate from model-generated reasoning: every action is validated by trusted native code against the capability registry, current permission state, user intent, and policy.
- Design for Android first, with a provider-neutral device capability contract that can later support desktop and other operating systems without pretending their permissions and capabilities are identical.

### Device-control acceptance criteria

- A user can ask by voice to open a supported app or system destination and the client verifies the resulting state.
- The agent can enumerate device capabilities and permissions without assuming unavailable APIs exist.
- Permission-denied, unsupported, background-restricted, locked-device, and OS-version-specific cases fail safely with an actionable explanation.
- High-impact actions require explicit confirmation and cannot be authorized by uncertain transcription or ambient audio.
- Accessibility-based automation is opt-in, disclosed, revocable, and independently tested; core device control works without it where official APIs suffice.
- Tests cover authorization, permission revocation, duplicate delivery, interruption/cancellation, stale device state, and truthful success/failure reporting.

Detailed scope and Android implementation boundaries: [Device Control Requirements](./DEVICE_CONTROL_REQUIREMENTS.md).


## Implementation milestone: live speech transport

The first end-to-end voice path uses GPT-Live 1.2 over WebRTC as the speech interface and the existing Engineering Director Eve session as the task backend.

- The server creates the live session only after bearer authentication and active tenant-membership verification. The OpenAI API key remains server-side.
- Live speech uses client delegation. The Android client correlates transcript fragments with delegation IDs, sends each delegated request through the existing Eve session, and returns verified agent output through Live commentary events.
- The Android client requests microphone permission at runtime. Starting a voice session is an explicit user action; ending it closes the live session. Closing voice does not cancel an already-running Eve task. Users can choose from the provider's documented built-in voice IDs; the selected voice is stored in Android secure local storage and applies to the next session. Recent user and assistant transcript captions are visible in the workspace.
- Input and output transcript fragments are retained as bounded rolling context and correlated with delegation offsets. The latest user request is sent to Eve with that context; speech recognition is treated as fallible user-provided input, not verified fact. Delegated tasks are serialized, and queued requests are not described as started until the backend begins processing them.
- Existing native approval and question interactions remain authoritative. Spoken agreement cannot bypass a required approval; the user must complete the approval in the workspace UI.
- Hosted realtime voice is disabled unless `ENGINEERING_DIRECTOR_VOICE_MODE=hosted`, `ENGINEERING_DIRECTOR_VOICE_ENABLED=true`, and a server-side `OPENAI_API_KEY` are all configured. A missing/unknown mode defaults to `off`; `local` mode is explicitly rejected by the hosted-session route and never falls through to OpenAI. No provider session is created by default. The initial local speech/local reasoning path is implemented: Android on-device ASR/TTS, authenticated tenant-scoped Eve handoff, server-side Ollama model selection, and spoken local replies. It is turn-based, requires explicit local routing configuration, and has not yet passed live Ollama/device/network-audit verification.

Current implementation also bounds the rolling transcript, serializes a small number of in-flight/queued delegations as operational backpressure, stops microphone capture when the app backgrounds, and exposes a visible microphone/usage notice. Unexpected channel/peer failure is surfaced instead of being presented as a successful reconnect.

Remaining before enabling the feature for customers: complete CI verification of the current Android native build; verify microphone/speaker behavior and permission lifecycle on physical Android devices; implement true reconnect/resume and explicit interruption semantics; test network loss, session cleanup, long-running tasks and approval handoff; add tenant/user usage limits and active-session expiry; add voice previews and accessibility review.

## 7. Zero-metered-cost voice mode

A local/self-hosted voice mode is a product requirement. It must not silently call a metered speech, realtime voice, or reasoning API.

### Cost contract

- Provide distinct modes: `local` (no metered third-party inference), `hosted` (explicitly selected provider-backed service), and `off`.
- `local` mode must never fall back to a hosted provider when a local component is unavailable. Fail closed with a clear explanation and preserve the transcript/task state.
- Do not create a hosted realtime session, call cloud speech recognition, cloud speech synthesis, or invoke a metered hosted reasoning model in local mode.
- Show the selected mode and explain that local mode avoids third-party inference charges but still consumes the user's device/server compute, electricity, network, and any separately operated infrastructure.
- Hosted mode must be opt-in and show the provider and applicable usage basis before the session begins. A server feature flag alone is not user consent to incur per-session charges.
- Tests must prove local mode does not call hosted provider adapters, including on missing models, timeouts, unsupported audio formats, and provider failures.

### Local-mode architecture target

- Android speech recognition uses an OS on-device recognizer only when the OS confirms on-device availability. Do not silently substitute a network-backed recognizer.
- Android speech synthesis uses an installed local TTS voice only when the engine reports that the selected voice does not require network connectivity. Otherwise report that local speech output is unavailable.
- Audio is processed on the device and is not uploaded to a speech vendor. Only recognized text is sent to the configured Engineering Director agent endpoint.
- Reasoning and tool selection use a user-operated local model runtime, initially targeting an Ollama-compatible endpoint on a user-controlled computer or server. The backend must verify tool-calling/streaming support for the selected model before advertising agent capability parity.
- The local model endpoint is server configuration, never a URL supplied by an untrusted client. Do not expose an unauthenticated model server to the public internet; require a trusted private network or authenticated gateway.
- The existing authenticated Eve session, tenant/workspace authorization, tool policy, approval gates, durable tasks, and progress reporting remain the execution path. Local inference must not create a privileged alternate agent.
- The initial local voice experience may use turn-based on-device speech recognition and synthesis. Do not claim Muse-equivalent full-duplex latency or interruption until measured and tested. Speech output must be interruptible, and interrupting speech must not cancel an agent task.
- If local ASR, TTS, or reasoning is unavailable, offer text interaction or explain the missing local component. Never silently route to OpenAI, Anthropic, Meta, or another metered provider.

### Local-mode acceptance tests

- With local mode selected, intercept outbound requests and prove no requests are made to hosted speech, realtime, or reasoning APIs.
- Remove or stop the local model runtime and verify the app reports unavailability without hosted fallback.
- Verify on-device recognition and synthesis availability before starting; reject network-required engines in local mode.
- Verify raw microphone audio remains on device and only bounded transcript text reaches the authenticated agent backend.
- Verify agent tools, tenant boundaries, approval requirements, progress, and durable task behavior are identical to text mode.
- Verify the UI distinguishes local mode from hosted, provider-metered mode and does not describe infrastructure as cost-free.

### Local model preflight status

The Ollama capability preflight in `src/ai/local-model-runtime.ts`, the OpenAI-compatible local model adapter in `src/ai/local-model-provider.ts`, tool-call/streaming/cancellation tests, authenticated local-model status route, and Android local speech-to-agent wiring are implemented. Mock-based CI tests do not establish live compatibility with the user's Ollama runtime. The operator-run `scripts/eval-local-ollama.mjs`, physical Android device tests, and end-to-end network-call audit remain required before local voice can be described as runtime-verified.
