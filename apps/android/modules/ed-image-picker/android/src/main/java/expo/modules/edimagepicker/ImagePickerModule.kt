package expo.modules.edimagepicker

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellableContinuation
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import java.io.ByteArrayOutputStream
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

private const val PICK_IMAGES_REQUEST_CODE = 7318
private const val MAX_SCREENSHOT_COUNT = 3
private const val MAX_SCREENSHOT_BYTES = 5 * 1024 * 1024
private const val MAX_SCREENSHOT_TOTAL_BYTES = 10 * 1024 * 1024

class ImagePickerModule : Module() {
  private var pendingPicker: CancellableContinuation<List<Uri>>? = null

  override fun definition() = ModuleDefinition {
    Name("EngineeringDirectorImagePicker")

    AsyncFunction("pickImagesAsync") Coroutine {
      pickImages()
    }

    OnActivityResult { _, payload ->
      if (payload.requestCode != PICK_IMAGES_REQUEST_CODE) {
        return@OnActivityResult
      }

      val continuation = pendingPicker
      pendingPicker = null
      if (continuation == null || !continuation.isActive) {
        return@OnActivityResult
      }

      if (payload.resultCode != Activity.RESULT_OK) {
        continuation.resume(emptyList())
        return@OnActivityResult
      }

      val data = payload.data
      val selected = mutableListOf<Uri>()
      data?.clipData?.let { clip ->
        for (index in 0 until clip.itemCount) {
          clip.getItemAt(index).uri?.let(selected::add)
        }
      }
      if (selected.isEmpty()) {
        data?.data?.let(selected::add)
      }
      continuation.resume(selected.distinct())
    }

    OnDestroy {
      pendingPicker?.cancel()
      pendingPicker = null
    }
  }

  private suspend fun pickImages(): List<Map<String, Any?>> {
    val uris = suspendCancellableCoroutine<List<Uri>> { continuation ->
      if (pendingPicker != null) {
        continuation.resumeWithException(
          IllegalStateException("The screenshot picker is already open."),
        )
        return@suspendCancellableCoroutine
      }

      pendingPicker = continuation
      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "image/*"
        putExtra(
          Intent.EXTRA_MIME_TYPES,
          arrayOf("image/png", "image/jpeg", "image/webp"),
        )
        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }

      try {
        appContext.throwingActivity.startActivityForResult(
          intent,
          PICK_IMAGES_REQUEST_CODE,
        )
      } catch (error: Throwable) {
        if (pendingPicker === continuation) pendingPicker = null
        continuation.resumeWithException(error)
      }

      continuation.invokeOnCancellation {
        if (pendingPicker === continuation) pendingPicker = null
      }
    }

    if (uris.isEmpty()) return emptyList()
    if (uris.size > MAX_SCREENSHOT_COUNT) {
      throw IllegalArgumentException("Attach no more than 3 screenshots at once.")
    }

    val images = withContext(Dispatchers.IO) {
      uris.map(::readScreenshot)
    }
    val totalBytes = images.sumOf { it["byteLength"] as Int }
    if (totalBytes > MAX_SCREENSHOT_TOTAL_BYTES) {
      throw IllegalArgumentException("The combined screenshot size must be 10 MB or less.")
    }
    return images
  }

  private fun readScreenshot(uri: Uri): Map<String, Any?> {
    val context = appContext.reactContext
      ?: throw IllegalStateException("Android application context is unavailable.")
    val resolver = context.contentResolver
    val mimeType = resolver.getType(uri)
      ?: throw IllegalArgumentException("The selected file type could not be identified.")
    if (mimeType !in setOf("image/png", "image/jpeg", "image/webp")) {
      throw IllegalArgumentException("Use PNG, JPEG, or WebP screenshots.")
    }

    val name = resolver.query(
      uri,
      arrayOf(OpenableColumns.DISPLAY_NAME),
      null,
      null,
      null,
    )?.use { cursor ->
      if (cursor.moveToFirst()) {
        cursor.getString(cursor.getColumnIndexOrThrow(OpenableColumns.DISPLAY_NAME))
      } else {
        null
      }
    } ?: "screenshot"

    val bytes = resolver.openInputStream(uri)?.use { input ->
      val output = ByteArrayOutputStream()
      val buffer = ByteArray(8192)
      var total = 0
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        total += count
        if (total > MAX_SCREENSHOT_BYTES) {
          throw IllegalArgumentException("Each screenshot must be smaller than 5 MB.")
        }
        output.write(buffer, 0, count)
      }
      output.toByteArray()
    } ?: throw IllegalArgumentException("The selected screenshot could not be read.")

    if (bytes.isEmpty()) {
      throw IllegalArgumentException("The selected screenshot is empty.")
    }

    return mapOf(
      "uri" to uri.toString(),
      "name" to name,
      "mimeType" to mimeType,
      "base64" to Base64.encodeToString(bytes, Base64.NO_WRAP),
      "byteLength" to bytes.size,
    )
  }
}