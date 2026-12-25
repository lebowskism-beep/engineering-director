package expo.modules.offlinespeech

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import java.util.Locale
import java.util.UUID
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

class OfflineSpeechModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())
  private var activeRecognizer: SpeechRecognizer? = null
  private var activeRecognition: kotlinx.coroutines.CancellableContinuation<Map<String, Any?>>? = null
  private var textToSpeech: TextToSpeech? = null

  private val context: Context
    get() = appContext.reactContext?.applicationContext
      ?: throw IllegalStateException("Android application context is unavailable.")

  override fun definition() = ModuleDefinition {
    Name("OfflineSpeechModule")
    Events("onPartialResult", "onSpeechState")

    val getCapabilitiesHandler: suspend () -> Map<String, Any?> = { ->
      val microphonePermissionGranted =
        context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
          PackageManager.PERMISSION_GRANTED
      val onDeviceRecognitionAvailable =
        Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
          SpeechRecognizer.isOnDeviceRecognitionAvailable(context)
      val localTtsAvailable = try {
        val engine = getTextToSpeechEngine()
        mainThreadResult { findOfflineVoice(engine, Locale.getDefault().toLanguageTag()) != null }
      } catch (_: Exception) {
        false
      }

      mapOf(
        "platform" to "android",
        "apiLevel" to Build.VERSION.SDK_INT,
        "microphonePermissionGranted" to microphonePermissionGranted,
        "onDeviceRecognitionAvailable" to onDeviceRecognitionAvailable,
        "localTextToSpeechAvailable" to localTtsAvailable,
      )
    
    }
    AsyncFunction("getCapabilitiesAsync") Coroutine getCapabilitiesHandler

    AsyncFunction("startListeningAsync") Coroutine { localeTag: String? ->
      startListening(localeTag)
    }

    Function("stopListening") {
      mainHandler.post { activeRecognizer?.stopListening() }
    }

    Function("cancelListening") {
      mainHandler.post {
        activeRecognizer?.cancel()
        activeRecognizer?.destroy()
        activeRecognizer = null
        activeRecognition?.cancel(CancellationException("Offline speech recognition cancelled."))
        activeRecognition = null
      }
    }

    AsyncFunction("speakAsync") Coroutine { text: String, localeTag: String? ->
      speakOffline(text, localeTag)
    }

    Function("stopSpeaking") {
      mainHandler.post { textToSpeech?.stop() }
    }

    OnDestroy {
      mainHandler.post {
        activeRecognizer?.cancel()
        activeRecognizer?.destroy()
        activeRecognizer = null
        activeRecognition?.cancel(CancellationException("Offline speech module destroyed."))
        activeRecognition = null
        textToSpeech?.stop()
        textToSpeech?.shutdown()
        textToSpeech = null
      }
    }
  }

  private suspend fun startListening(localeTag: String?): Map<String, Any?> {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
      throw IllegalStateException("On-device speech recognition requires Android 12 or newer.")
    }
    if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      throw SecurityException("Microphone permission has not been granted.")
    }
    if (!SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) {
      throw IllegalStateException("This device does not provide an on-device speech recognizer.")
    }

    return suspendCancellableCoroutine { continuation ->
      mainHandler.post {
        if (!continuation.isActive) return@post
        if (activeRecognizer != null) {
          continuation.resumeWithException(
            IllegalStateException("An offline speech recognition session is already active."),
          )
          return@post
        }

        try {
          val recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(context)
          activeRecognizer = recognizer
          activeRecognition = continuation

          fun finish(result: Map<String, Any?>? = null, error: Throwable? = null) {
            if (activeRecognizer === recognizer) {
              recognizer.destroy()
              activeRecognizer = null
            }
            if (activeRecognition === continuation) activeRecognition = null
            if (continuation.isActive) {
              if (error != null) continuation.resumeWithException(error)
              else continuation.resume(result ?: mapOf("transcript" to ""))
            }
            sendEvent("onSpeechState", mapOf("state" to "idle"))
          }

          recognizer.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
              sendEvent("onSpeechState", mapOf("state" to "listening"))
            }
            override fun onBeginningOfSpeech() = Unit
            override fun onRmsChanged(rmsdB: Float) = Unit
            override fun onBufferReceived(buffer: ByteArray?) = Unit
            override fun onEndOfSpeech() {
              sendEvent("onSpeechState", mapOf("state" to "processing"))
            }
            override fun onError(error: Int) {
              finish(error = IllegalStateException("On-device speech recognition failed (code $error)."))
            }
            override fun onResults(results: Bundle?) {
              val transcript = results
                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull()
                .orEmpty()
              sendEvent("onPartialResult", mapOf("transcript" to transcript, "isFinal" to true))
              finish(mapOf("transcript" to transcript))
            }
            override fun onPartialResults(partialResults: Bundle?) {
              val transcript = partialResults
                ?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                ?.firstOrNull()
                .orEmpty()
              if (transcript.isNotBlank()) {
                sendEvent("onPartialResult", mapOf("transcript" to transcript, "isFinal" to false))
              }
            }
            override fun onEvent(eventType: Int, params: Bundle?) = Unit
          })

          val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, localeTag ?: Locale.getDefault().toLanguageTag())
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
            // The on-device recognizer factory is the guarantee against network-recognizer fallback.
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true)
          }
          recognizer.startListening(intent)

          continuation.invokeOnCancellation {
            mainHandler.post {
              if (activeRecognizer === recognizer) {
                recognizer.cancel()
                recognizer.destroy()
                activeRecognizer = null
                activeRecognition = null
              }
            }
          }
        } catch (error: Throwable) {
          activeRecognizer?.destroy()
          activeRecognizer = null
          activeRecognition = null
          if (continuation.isActive) continuation.resumeWithException(error)
        }
      }
    }
  }

  private suspend fun getTextToSpeechEngine(): TextToSpeech =
    suspendCancellableCoroutine { continuation ->
      mainHandler.post {
        textToSpeech?.let {
          continuation.resume(it)
          return@post
        }

        var createdEngine: TextToSpeech? = null
        try {
          createdEngine = TextToSpeech(context) { status ->
            mainHandler.post {
              val engine = createdEngine
              if (engine == null) {
                if (continuation.isActive) {
                  continuation.resumeWithException(
                    IllegalStateException("The Android text-to-speech engine did not initialize."),
                  )
                }
              } else if (status == TextToSpeech.SUCCESS) {
                if (continuation.isActive) {
                  textToSpeech = engine
                  continuation.resume(engine)
                } else {
                  engine.shutdown()
                }
              } else {
                engine.shutdown()
                if (continuation.isActive) {
                  continuation.resumeWithException(
                    IllegalStateException("The Android text-to-speech engine is unavailable."),
                  )
                }
              }
            }
          }
        } catch (error: Throwable) {
          if (continuation.isActive) continuation.resumeWithException(error)
        }

        continuation.invokeOnCancellation {
          mainHandler.post {
            if (textToSpeech !== createdEngine) createdEngine?.shutdown()
          }
        }
      }
    }

  private fun findOfflineVoice(engine: TextToSpeech, localeTag: String?): Voice? {
    val targetLocale = Locale.forLanguageTag(localeTag ?: Locale.getDefault().toLanguageTag())
    return engine.voices
      ?.filter { voice ->
        !voice.isNetworkConnectionRequired &&
          voice.locale.language.equals(targetLocale.language, ignoreCase = true)
      }
      ?.maxByOrNull { voice ->
        when {
          voice.locale == targetLocale -> 2
          voice.locale.country == targetLocale.country -> 1
          else -> 0
        }
      }
  }

  private suspend fun speakOffline(text: String, localeTag: String?) {
    if (text.isBlank()) throw IllegalArgumentException("Text to speak must not be empty.")
    val engine = getTextToSpeechEngine()

    suspendCancellableCoroutine<Unit> { continuation ->
      mainHandler.post {
        if (!continuation.isActive) return@post
        val voice = findOfflineVoice(engine, localeTag)
        if (voice == null) {
          continuation.resumeWithException(
            IllegalStateException("No installed offline text-to-speech voice is available for this language."),
          )
          return@post
        }

        engine.voice = voice
        val utteranceId = UUID.randomUUID().toString()
        engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
          override fun onStart(id: String?) = Unit
          override fun onDone(id: String?) {
            if (id == utteranceId && continuation.isActive) continuation.resume(Unit)
          }
          override fun onStop(id: String?, interrupted: Boolean) {
            if (id == utteranceId && continuation.isActive) continuation.resume(Unit)
          }
          @Deprecated("Deprecated in Android API")
          override fun onError(id: String?) {
            if (id == utteranceId && continuation.isActive) {
              continuation.resumeWithException(IllegalStateException("Offline text-to-speech failed."))
            }
          }
          override fun onError(id: String?, errorCode: Int) {
            if (id == utteranceId && continuation.isActive) {
              continuation.resumeWithException(
                IllegalStateException("Offline text-to-speech failed (code $errorCode)."),
              )
            }
          }
        })

        val status = engine.speak(text, TextToSpeech.QUEUE_FLUSH, Bundle(), utteranceId)
        if (status == TextToSpeech.ERROR && continuation.isActive) {
          continuation.resumeWithException(IllegalStateException("Offline text-to-speech could not start."))
        }
        continuation.invokeOnCancellation {
          mainHandler.post { engine.stop() }
        }
      }
    }
  }

  private suspend fun <T> mainThreadResult(block: () -> T): T =
    suspendCancellableCoroutine { continuation ->
      mainHandler.post {
        try {
          if (continuation.isActive) continuation.resume(block())
        } catch (error: Throwable) {
          if (continuation.isActive) continuation.resumeWithException(error)
        }
      }
    }
}
