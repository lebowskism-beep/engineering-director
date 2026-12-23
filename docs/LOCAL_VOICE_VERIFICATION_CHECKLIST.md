# Local Voice Verification Checklist

This checklist separates CI evidence from live device/runtime evidence. A green JavaScript build does not prove Android on-device speech or a live local model works.

## Current implementation boundary

The Android client has a turn-based local speech path with two entry points:

1. **One-tap conversation:** the user starts the microphone, Android on-device speech recognition produces a transcript, the app submits it through the authenticated Engineering Director workspace to the operator-selected local Ollama model, and Android local text-to-speech reads the response.
2. **Manual dictation:** the user records a transcript and chooses when to submit it.

The one-tap flow is enabled only when on-device recognition, local reasoning readiness, and an offline TTS voice are all confirmed. It is still turn-based. It is not continuous hands-free conversation, wake-word activation, barge-in, or full-duplex speech. Hosted real-time voice is a separate, explicitly enabled mode.

## Before testing

- Use a development backend that you control. The backend process must be able to reach the configured Ollama runtime.
- Keep Ollama bound to loopback or behind a trusted authenticated gateway. Do not expose an unauthenticated Ollama port to the public internet.
- Install the selected model in Ollama and verify its context allocation. Configure `ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS` to the actual allocated context, not the model card's theoretical maximum.
- Set the server environment explicitly:

```dotenv
ENGINEERING_DIRECT_MODEL_ROUTING=local
ED_LOCAL_MODEL_PROVIDER=ollama
ED_LOCAL_MODEL_BASE_URL=http://127.0.0.1:11434
ED_LOCAL_MODEL_ID=qwen3.5:9b
ED_LOCAL_MODEL_CONTEXT_WINDOW_TOKENS=<actual-runtime-context>
```

- Do not set hosted voice mode or rely on an OpenAI API key. The local route must work independently of hosted inference credentials.
- If the backend runs on a different machine from Ollama, use a trusted HTTPS endpoint reachable by the backend. The Android device's network address and its own loopback are not the backend's loopback.

## Live Ollama compatibility check

From the machine running Ollama, with the model installed and the local endpoint available:

```bash
ED_LOCAL_MODEL_ID=qwen3.5:9b node scripts/eval-local-ollama.mjs
```

If Ollama is not on the default local endpoint, set `ED_LOCAL_MODEL_BASE_URL`. If the runtime requires an API key, set `ED_LOCAL_MODEL_API_KEY` in the process environment. Do not paste credentials into logs or source control.

A passing harness must demonstrate:

- The model is present and advertises tool capability.
- The model emits a real function/tool call for the deterministic synthetic tool.
- The tool result is incorporated into the model's final response.
- OpenAI-compatible streaming emits text and a terminal marker.

This is a protocol smoke test, not a complete evaluation of reasoning quality, Eve approval semantics, long-context reliability, or every possible tool schema.

## Android physical-device checks

Use an Android 12/API 31+ device with the relevant offline speech language packs and TTS voice installed.

- Confirm the app reports on-device recognition available.
- Confirm local TTS availability and the selected voice does not require network access.
- Deny microphone permission and verify dictation fails clearly without attempting recognition.
- Grant microphone permission and verify dictation works in airplane mode.
- Use the one-tap Talk to local agent action and confirm the recognized transcript reaches the local model and the reply is spoken offline.
- Use manual dictation separately and verify transcript review/submission still works.
- Verify the full reply remains visible even when spoken output is shortened.
- Verify approval/input requests remain visible in the workspace and are not treated as completed merely because a spoken notice was played.
- Stop recognition and speech mid-operation; confirm resources are released and a new session can start.
- Background the app during recognition and verify the session is cancelled cleanly.
- Repeat with network access disabled after the workspace is authenticated, and inspect the backend/runtime logs for unintended hosted inference calls.

## Fail-closed checks

- Set voice mode to `off`: hosted voice must not start.
- Set voice mode to `local`: the hosted realtime endpoint must reject the request without contacting the hosted provider.
- Leave local model routing unselected: local voice handoff must remain disabled.
- Stop Ollama or select a missing model: local model status must report unavailable and handoff must remain disabled.
- Select a model without tool support: local model selection must fail rather than silently route to a hosted model.
- Remove the offline TTS voice or offline recognition pack: the corresponding local feature must report unavailable rather than use a network-backed substitute.

## Evidence to record

For each run, record:

- Device model, Android version/API level, app build identifier.
- Recognition provider/capability result and installed offline language pack.
- TTS engine, voice locale, and network-required flag.
- Ollama version, model identifier, quantization, context allocation, and harness output.
- Backend routing mode and whether the authenticated status endpoint returned local-ready.
- End-to-end transcript latency, model response latency, TTS start latency, and any failure.
- Network-call audit result and relevant redacted logs.

Do not record raw microphone audio by default. Do not include access tokens, API keys, or other credentials in evidence.

## Acceptance levels

- **CI verified:** TypeScript, Expo export/prebuild, and Android native compilation pass.
- **Runtime verified:** the live Ollama harness passes against the exact model/runtime configuration.
- **Device verified:** the physical-device checks pass on a declared Android device.
- **Privacy verified:** a network-call audit confirms local mode did not contact hosted speech or reasoning inference.
- **Conversation-quality verified:** latency, interruption, recovery, and task completion meet explicit product targets.

Do not collapse these into one undifferentiated "voice works" status.
