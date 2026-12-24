package expo.modules.edimagepicker

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import expo.modules.kotlin.activityresult.AppContextActivityResultLauncher
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.ByteArrayOutputStream

private const val MAX_SCREENSHOT_COUNT = 3
private const val MAX_SCREENSHOT_BYTES = 2_000_000
private const val MAX_SCREENSHOT_TOTAL_BYTES = 2_800_000

/**
 * Uses Android's system Photo Picker. AndroidX provides a system-document-picker
 * fallback on devices where the Photo Picker is unavailable. Neither path needs
 * broad media-library permission.
 */
private class ScreenshotPickerContract : AppContextActivityResultContract<Boolean, List<Uri>> {
  private val delegate = ActivityResultContracts.PickMultipleVisualMedia(MAX_SCREENSHOT_COUNT)
  private val request = PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)

  override fun createIntent(context: Context, input: Boolean): Intent =
    delegate.createIntent(context, request)

  override fun parseResult(input: Boolean, resultCode: Int, intent: Intent?): List<Uri> =
    delegate.parseResult(request, resultCode, intent)
}

class ImagePickerModule : Module() {
  private lateinit var pickerLauncher: AppContextActivityResultLauncher<Boolean, List<Uri>>

  override fun definition() = ModuleDefinition {
    Name("EngineeringDirectorImagePicker")

    RegisterActivityContracts {
      pickerLauncher = registerForActivityResult(ScreenshotPickerContract())
    }

    val pickImagesHandler: suspend () -> List<Map<String, Any?>> = { ->
      pickImages()
    }
    AsyncFunction("pickImagesAsync") Coroutine pickImagesHandler
  }

  private suspend fun pickImages(): List<Map<String, Any?>> {
    val uris = pickerLauncher.launch(true)
    if (uris.isEmpty()) return emptyList()
    if (uris.size > MAX_SCREENSHOT_COUNT) {
      throw IllegalArgumentException("Attach no more than 3 screenshots at once.")
    }

    val images = uris.map(::readScreenshot)
    val totalBytes = images.sumOf { it["byteLength"] as Int }
    if (totalBytes > MAX_SCREENSHOT_TOTAL_BYTES) {
      throw IllegalArgumentException("The combined screenshot size must be 2.8 MB or less.")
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
          throw IllegalArgumentException("Each screenshot must be 2 MB or smaller.")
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
