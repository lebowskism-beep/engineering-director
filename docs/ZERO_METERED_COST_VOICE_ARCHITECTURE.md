# Zero-metered-cost voice architecture

Status: Architecture decision and implementation contract. Server-side local reasoning-model selection, Android on-device ASR/TTS, and the initial authenticated turn-based voice-to-agent path are implemented behind explicit configuration. Physical-device verification, live Ollama compatibility evaluation, end-to-end network-call auditing, and hands-free/full-duplex conversation remain outstanding.

## Objective

Add a voice mode that does not call a metered third-party speech, realtime voice, or reasoning API. Preserve Engineering Director's existing authenticated agent runtime and capability policy.

## Modes

| Mode | Inference location | Metered third-party inference | Behavior |
|---|---|---:|---|
| Local | Android device for speech; user-operated local model runtime for reasoning | No | Fail closed if a local component is missing. |
| Hosted | Explicitly selected hosted providers | Yes, depending on provider | Require clear provider and usage disclosure before start. |
| Off | None | No | Voice controls remain unavailable. |

Local mode is not equivalent to zero operating cost. It uses device/server compute, electricity, network, and any separately operated infrastructure. The guarantee is no metered third-party inference calls.

## Implemented local reasoning-model adapter

The server-side Eve agent can now select an Ollama-compatible model when the operator explicitly sets:

- `ENGINEERING_DIRECT_MODEL_ROUTING=local`
- `ED_LOCAL_MODEL_PROVIDER=ollama`
- `ED_LOCAL_MODEL_BASE_URL=http://127.0.0.1:11434` for a local Ollama process, or an HTTPS URL for an operator-managed remote runtime
- `ED_LOCAL_MODEL_ID` to an installed model identifier
- `ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS` to the context length actually allocated by the runtime
- `ED_LOCAL_MODEL_API_KEY` optionally supplies a server-only bearer credential for an operator-managed HTTPS gateway; the same credential is used for capability preflight and model requests

The adapter uses `@ai-sdk/openai-compatible` and Ollama's OpenAI Chat Completions endpoint. It reports usage where the runtime supplies it. The provider is named `ollama`, so Eve does not mistake it for OpenAI and inject OpenAI-specific hosted capabilities.

Before each model selection, the server calls Ollama's `/api/show` endpoint and requires the selected model to advertise native tool support. Missing configuration, an unreachable runtime, a missing model, or absent tool capability fails the model selection. There is no hosted fallback. HTTP is allowed only for loopback endpoints; non-loopback endpoints must use HTTPS. Redirects are rejected.

The adapter's tests exercise the OpenAI-compatible tool-call round trip with a deterministic mock endpoint, including tool execution and the final response. They also verify streaming text, request cancellation, configuration validation, and fail-closed capability preflight. These tests establish SDK protocol compatibility for the mock contract, not live compatibility with every Ollama model. A real local Ollama integration run and model-quality evaluation remain outstanding.

The configured runtime must be reachable from the **Eve agent server process**. A cloud-hosted backend cannot reach an end user's laptop or Android device through `127.0.0.1`. To use a laptop-hosted Ollama instance, run the backend on that same host or provide a trusted HTTPS endpoint reachable by the backend. Never expose an unauthenticated Ollama listener directly to the public internet.

This adapter does not implement local speech recognition or speech synthesis. It is a local reasoning-model capability that can later be combined with the Android on-device audio components below.

## Implemented Android offline speech module

The local Android module lives at apps/android/modules/ed-offline-speech and is autolinked by Expo.

- Speech recognition checks SpeechRecognizer.isOnDeviceRecognitionAvailable and uses SpeechRecognizer.createOnDeviceSpeechRecognizer only on Android 12/API 31 or newer. It never falls back to the general system recognizer or a network recognizer.
- Partial/final transcripts and listening state are exposed to JavaScript as native events. Cancellation destroys the recognizer.
- Text-to-speech selects only installed Android voices where Voice.isNetworkConnectionRequired is false. If no matching local voice exists, speech output fails instead of using a network voice.
- The module exposes capability checks and requires the app to obtain Android's runtime microphone permission before recognition.
- OfflineSpeechControls checks the authenticated `GET /api/local-model/status` endpoint before enabling agent handoff. The endpoint verifies tenant membership and runs the server-side Ollama capability preflight; it exposes only a ready/unavailable result, not the model URL or credentials.
- When the server reports a ready local model, the Android UI can submit the recognized transcript through the existing authenticated Eve session and speak the returned agent response using the offline TTS voice. Agent approvals and questions remain in the existing workspace interaction queue.
- Spoken agent responses are bounded to 1,200 characters; the full answer remains visible in the transcript. The UI does not send the transcript to Eve unless the local model status endpoint confirms local routing is selected and healthy.

The module has passed Android TypeScript checking, Expo JavaScript export, Expo local-module autolinking resolution, and native project generation in the isolated development environment. A local Android SDK was not available for Kotlin compilation in that environment. The Android CI build is the required native compile check. Physical-device testing must still verify API-level support, microphone permission, downloaded offline recognition language packs, installed offline TTS voices, interruption, and lifecycle cleanup.

The initial turn-based local voice path is now connected: on-device recognition, authenticated tenant-scoped Eve session submission, and local TTS playback. The server must be configured with `ENGINEERING_DIRECT_MODEL_ROUTING=local` and must be able to reach its configured Ollama runtime. The Android client first checks the authenticated local-model status endpoint and disables agent handoff when local routing is not selected or the runtime preflight fails. This is not full-duplex Muse-style speech; physical-device testing, live Ollama evaluation, and end-to-end network-call auditing remain outstanding. No hosted voice fallback is introduced.

## Target data flow

```mermaid
flowchart LR
  A[Android microphone] --> B[Android on-device speech recognizer]
  B --> C[Recognized text]
  C --> D[Authenticated Engineering Director API]
  D --> E[Existing Eve session and policy]
  E --> F[Configured local model runtime]
  F --> E
  E --> G[Agent response and task progress]
  G --> H[Android local text-to-speech]
  H --> I[Speaker]
```

Raw audio stays on the device. Only bounded transcript text is sent to the authenticated agent endpoint. Agent execution continues through the same Eve session, tenant checks, workspace policy, approvals, and durable task state as typed requests.

## Component decisions

### Android speech recognition

Use Android's on-device speech-recognition capability only after checking that the OS reports it is available. Prefer the on-device recognizer API and explicitly request offline operation. Availability varies by Android version, installed speech services, language, and downloaded model packs. If unavailable, local mode must say so; it must not silently use a network-backed recognizer.

### Android speech synthesis

Use Android TextToSpeech with an installed voice whose engine metadata reports that network connectivity is not required. Voice quality and language coverage depend on the installed engine and voice data. If no suitable local voice is installed, offer transcript/text mode and explain how to make a local voice available; do not silently use cloud TTS.

### Local reasoning model

The initial target is a user-operated Ollama-compatible runtime on a trusted computer or server. The Engineering Director backend connects to a fixed server-side configured endpoint. The client cannot choose arbitrary model URLs. The endpoint must not be exposed publicly without authentication and network controls.

Before enabling a model for agent use, verify streaming responses, tool-call support, cancellation, context limits, and structured output behavior. Model names alone are not proof of capability. Do not advertise full agent capability parity until the selected local model passes the same tool-use and task tests as the hosted models.

The dedicated server-side provider adapter is now implemented in `src/ai/local-model-provider.ts`. It uses the OpenAI-compatible chat-completions interface, has deterministic tests for tool-call round trips, streaming, and cancellation, and is selected only when the operator explicitly sets `ENGINEERING_DIRECT_MODEL_ROUTING=local`. Live Ollama hardware/runtime compatibility and representative model task-quality evaluation remain outstanding.

The Ollama capability preflight is wired into the Eve model-selection path. Every local model selection checks the server-configured runtime's `/api/show` metadata and refuses to proceed unless the model advertises `tools`. This remains a capability gate, not proof of reliable behavior across all models. The endpoint, model ID, and context window must come exclusively from server configuration (`ED_LOCAL_MODEL_BASE_URL`, `ED_LOCAL_MODEL_ID`, and `ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS`), never from an Android request.

## Interaction model and limitations

The first deliverable should be turn-based: on-device recognition produces text, the existing agent handles it, and local TTS speaks the response. TTS playback must be interruptible. Interrupting playback does not cancel the underlying agent task.

This is not yet Meta Muse-style full-duplex speech-to-speech. Streaming partial recognition, low-latency turn-taking, barge-in while the recognizer is active, and concurrent background delegation are subsequent milestones. Measure latency on representative Android devices before making quality claims.

## Security and privacy

- Keep microphone audio on device in local mode; do not persist raw audio by default.
- Bound transcript payloads and treat recognized text as untrusted user input.
- Keep tenant authentication and authorization server-side.
- Configure the local model endpoint on the server, not from request bodies or model-generated tool arguments.
- Restrict the local model service to a trusted network and authenticate the gateway.
- Apply the existing approval policy to all tool calls, regardless of inference location.
- Never send local-mode requests to a hosted provider as fallback.

## Implementation sequence

1. Add an explicit mode/cost contract to server configuration and client preferences. Default to off until local mode is available; hosted mode requires explicit selection.
2. Implement an Android native module for on-device speech recognition and local TTS, with runtime capability checks and no network fallback. (Implemented; physical-device verification remains.)
3. Evaluate the implemented server-side Ollama adapter against a live local runtime and representative multi-step Eve tasks. Validate structured output, context limits, tool safety, latency, and recovery behavior.
4. Add end-to-end tests proving that local mode cannot reach hosted speech or reasoning adapters. (Server selection and hosted-voice non-fallback tests exist; full Android-to-agent network auditing remains.)
5. Add local-mode status, setup diagnostics, and a clear distinction between inference charges and infrastructure costs.
6. Benchmark on-device recognition/TTS and local reasoning on representative devices and networks.

## Definition of done

Local mode is not complete until an Android user can complete an authenticated, multi-step agent task using on-device speech recognition, a local reasoning model, and local speech synthesis, while tests prove there are no hosted inference calls and all existing security/approval controls remain effective.


## Live Ollama compatibility smoke test

Run `node scripts/eval-local-ollama.mjs` on a machine that can reach the configured Ollama instance, with `ED_LOCAL_MODEL_ID` set to an installed model. The script defaults to `http://127.0.0.1:11434`; set `ED_LOCAL_MODEL_BASE_URL` for a different trusted endpoint. It:

1. Calls `/api/show` and requires the model to advertise `tools`.
2. Requires a real model-generated function call for a deterministic synthetic weather tool, validates the arguments, supplies a fixed tool result, and checks that the model incorporates it in the final answer.
3. Opens a streaming chat-completions response, consumes server-sent events incrementally, and verifies assistant text plus the terminal `[DONE]` marker.

The script executes no shell commands or external tools and never calls a hosted inference provider. It is an operator-run smoke test, not a CI test, because CI cannot reach the user's private Ollama runtime. A passing result verifies basic live tool-call and streaming compatibility for that exact model/runtime combination. It does not establish task quality, Eve-specific behavior, long-context reliability, approval correctness, or zero external network calls by agent tools.
