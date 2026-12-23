# Engineering Director offline speech module

Android-only native speech capabilities for local-mode testing.

## Guarantees

- Recognition uses SpeechRecognizer.createOnDeviceSpeechRecognizer only after the Android API reports on-device support.
- Recognition is unavailable below Android 12/API 31. There is no general recognizer or network fallback.
- Speech output selects only installed voices with Voice.isNetworkConnectionRequired == false.
- Missing local recognition or TTS capability is reported as unavailable rather than silently switching to a hosted service.
- Microphone audio and transcripts are not written to persistent storage by this module.

## JavaScript API

- getCapabilitiesAsync()
- startListeningAsync(localeTag?)
- stopListening()
- cancelListening()
- speakAsync(text, localeTag?)
- stopSpeaking()

The Android app requests RECORD_AUDIO permission before starting recognition. The OfflineSpeechControls component is currently a device test panel; it does not yet delegate transcripts to Eve or speak agent responses.

## Device requirements

- Android 12/API 31 or newer with an available on-device speech recognition service and the requested offline language pack for recognition.
- An installed local TTS voice for the selected language.


Native Kotlin compilation and runtime behavior are verified by Android CI and physical-device testing respectively; a JavaScript bundle export alone does not validate the native APIs.
