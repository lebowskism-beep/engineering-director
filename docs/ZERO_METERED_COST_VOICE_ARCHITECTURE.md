# Zero-metered-cost voice architecture

Status: Architecture decision and implementation contract. Server-side local reasoning-model selection is implemented behind an explicit operator setting. Android offline speech recognition, offline text-to-speech, and the complete local voice path are not implemented yet.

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

The adapter uses `@ai-sdk/openai-compatible` and Ollama's OpenAI Chat Completions endpoint. It reports usage where the runtime supplies it. The provider is named `ollama`, so Eve does not mistake it for OpenAI and inject OpenAI-specific hosted capabilities.

Before each model selection, the server calls Ollama's `/api/show` endpoint and requires the selected model to advertise native tool support. Missing configuration, an unreachable runtime, a missing model, or absent tool capability fails the model selection. There is no hosted fallback. HTTP is allowed only for loopback endpoints; non-loopback endpoints must use HTTPS. Redirects are rejected.

The adapter's tests exercise the OpenAI-compatible tool-call round trip with a deterministic mock endpoint, including tool execution and the final response. They also verify streaming text, request cancellation, configuration validation, and fail-closed capability preflight. These tests establish SDK protocol compatibility for the mock contract, not live compatibility with every Ollama model. A real local Ollama integration run and model-quality evaluation remain outstanding.

The configured runtime must be reachable from the **Eve agent server process**. A cloud-hosted backend cannot reach an end user's laptop or Android device through `127.0.0.1`. To use a laptop-hosted Ollama instance, run the backend on that same host or provide a trusted HTTPS endpoint reachable by the backend. Never expose an unauthenticated Ollama listener directly to the public internet.

This adapter does not implement local speech recognition or speech synthesis. It is a local reasoning-model capability that can later be combined with the Android on-device audio components below.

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

The current agent model catalog and Eve model adapter do not yet establish that this local route works. Implement and test a dedicated provider adapter rather than assuming that an OpenAI-compatible HTTP surface guarantees compatible tool semantics.

A first server-side Ollama capability preflight now exists in `src/ai/local-model-runtime.ts`. It validates operator-supplied endpoint syntax, queries the configured model's `/api/show` metadata, and refuses to mark models that do not advertise `tools` as eligible. This is diagnostic groundwork only: it is not yet wired into agent model selection, does not prove reliable tool execution, and does not make local reasoning available to users. Its endpoint and model ID must come exclusively from server configuration (`ED_LOCAL_MODEL_BASE_URL` and `ED_LOCAL_MODEL_ID`), never from an Android request.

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
2. Implement an Android native module for on-device speech recognition and local TTS, with runtime capability checks and no network fallback.
3. Add a server-side local model adapter for the configured Ollama-compatible endpoint. Validate tool calls, streaming, cancellation, and context limits against the Eve runtime.
4. Add end-to-end tests proving that local mode cannot reach hosted speech or reasoning adapters.
5. Add local-mode status, setup diagnostics, and a clear distinction between inference charges and infrastructure costs.
6. Benchmark on-device recognition/TTS and local reasoning on representative devices and networks.

## Definition of done

Local mode is not complete until an Android user can complete an authenticated, multi-step agent task using on-device speech recognition, a local reasoning model, and local speech synthesis, while tests prove there are no hosted inference calls and all existing security/approval controls remain effective.
